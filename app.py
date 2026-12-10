"""NutriTrack: dependency-free local WSGI application."""
from contextlib import contextmanager
from nutrition import MASS_TO_GRAMS, UNIT_NAMES, parse_food_input, to_grams, calculate_nutrition
import wellness_store as wellness
import base64
import datetime as dt
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import secrets
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie
from wsgiref.simple_server import make_server

ROOT = Path(__file__).parent
# Minimal dotenv loader; no shell evaluation or secret logging.
for env_path in (ROOT/'.env', ROOT/'.env.local'):
    if env_path.is_file():
        for line in env_path.read_text().splitlines():
            line=line.strip()
            if line and not line.startswith('#') and '=' in line:
                name,value=line.split('=',1)
                if name.strip().replace('_','').isalnum():
                    os.environ.setdefault(name.strip(),value.strip().strip('\"').strip("'"))
DB = Path(os.environ.get('NUTRITRACK_DB', ROOT / 'data' / 'nutritrack.sqlite3'))
MEALS = ('Breakfast', 'Lunch', 'Dinner', 'Snacks')
NUTRIENTS = ('calories', 'protein', 'carbs', 'fat')
FOODS = [
    dict(name=n, calories=c, protein=p, carbs=b, fat=f, source='Built-in reference • approximate per 100 g')
    for n,c,p,b,f in [
        ('Chicken breast, cooked',165,31,0,3.6),('White rice, cooked',130,2.7,28.2,.3),
        ('Egg, whole',143,12.6,.7,9.5),('Banana',89,1.1,22.8,.3),('Rolled oats, dry',379,13.2,67.7,6.5),
        ('Greek yogurt, plain nonfat',59,10.2,3.6,.4),('Broccoli, cooked',35,2.4,7.2,.4),
        ('Salmon, cooked',206,22.1,0,12.4),('Apple',52,.3,13.8,.2),('Almonds',579,21.2,21.6,49.9),
        ('Avocado',160,2,8.5,14.7),('Tofu, firm',144,17.3,2.8,8.7),('Whole wheat bread',247,13,41,4.2),
        ('Milk, whole',61,3.2,4.8,3.3),('Potato, baked',93,2.5,21.2,.1),('Olive oil',884,0,0,100)
    ]
]


@contextmanager
def connect():
    DB.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA foreign_keys=ON')
    try:
        with con:
            yield con
    finally:
        con.close()


def init_db():
    with connect() as con:
        con.executescript('''
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS auth_attempts(identity TEXT NOT NULL, attempted INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS auth_attempt_time ON auth_attempts(attempted);
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS goals(user_id INTEGER PRIMARY KEY REFERENCES users(id), calories REAL DEFAULT 2000, protein REAL DEFAULT 100, carbs REAL DEFAULT 250, fat REAL DEFAULT 65);
        CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL, meal TEXT NOT NULL, name TEXT NOT NULL, grams REAL NOT NULL, calories REAL NOT NULL, protein REAL NOT NULL, carbs REAL NOT NULL, fat REAL NOT NULL, photo TEXT DEFAULT '', source TEXT DEFAULT 'Manual entry');
        CREATE INDEX IF NOT EXISTS entry_user_date ON entries(user_id,date);
        ''')
        # Additive migrations keep existing diaries intact.
        migrations = {
            'users': {'created_at': "TEXT NOT NULL DEFAULT ''", 'is_guest': 'INTEGER NOT NULL DEFAULT 0', 'avatar': "TEXT NOT NULL DEFAULT ''", 'measurement_units': 'TEXT'},
            'goals': {'updated_at': "TEXT NOT NULL DEFAULT ''"},
            'entries': {'quantity': 'REAL', 'unit': "TEXT NOT NULL DEFAULT 'g'", 'conversion_note': "TEXT NOT NULL DEFAULT ''", 'external_id': "TEXT NOT NULL DEFAULT ''", 'created_at': "TEXT NOT NULL DEFAULT ''", 'updated_at': "TEXT NOT NULL DEFAULT ''"}
        }
        for table, columns in migrations.items():
            existing = {row['name'] for row in con.execute(f'PRAGMA table_info({table})')}
            for name, declaration in columns.items():
                if name not in existing:
                    con.execute(f'ALTER TABLE {table} ADD COLUMN {name} {declaration}')
        con.execute('UPDATE entries SET quantity=grams WHERE quantity IS NULL')
        con.executescript(wellness.SCHEMA)
        con.execute('PRAGMA user_version=5')


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    return salt + ':' + hashlib.pbkdf2_hmac('sha256', password.encode(), salt.encode(), 260000).hex()


def number(value, maximum=100000):
    try:
        n = float(value)
    except (TypeError, ValueError):
        raise ValueError('Enter valid numeric values.')
    if not math.isfinite(n) or n < 0 or n > maximum:
        raise ValueError('Values must be finite, nonnegative, and within the allowed range.')
    return n


def valid_date(value):
    try:
        return dt.date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        raise ValueError('Choose a valid date.')


def photo_value(value):
    if not value:
        return ''
    if not isinstance(value, str) or len(value) > 2800000:
        raise ValueError('Photo must be smaller than 2 MB.')
    try:
        header, encoded = value.split(',', 1)
        raw = base64.b64decode(encoded, validate=True)
        valid = (header == 'data:image/jpeg;base64' and raw.startswith(b'\xff\xd8\xff')) or (header == 'data:image/png;base64' and raw.startswith(b'\x89PNG\r\n\x1a\n')) or (header == 'data:image/webp;base64' and raw.startswith(b'RIFF') and raw[8:12] == b'WEBP')
        if not valid or len(raw) > 2 * 1024 * 1024:
            raise ValueError()
    except Exception:
        raise ValueError('Upload a PNG, JPEG, or WebP image smaller than 2 MB.')
    return value


def suggest_foods(photo, key):
    photo = photo_value(photo)
    if not photo:
        raise ValueError('Attach a meal photo first.')
    if not isinstance(key, str) or not key.startswith('sk-') or not key.isascii() or any(c.isspace() for c in key) or len(key) > 512:
        raise ValueError('Enter a valid OpenAI API key.')
    request = urllib.request.Request(
        'https://api.openai.com/v1/chat/completions',
        headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'},
        data=json.dumps({
            'model': 'gpt-4o-mini',
            'response_format': {'type': 'json_object'},
            'max_completion_tokens': 200,
            'messages': [{'role': 'user', 'content': [
                {'type': 'text', 'text': 'Identify up to four likely visible foods. Return JSON with a foods array of short English USDA search terms, one per visible food. Use an empty array if no food is recognizable. Do not estimate weights or nutrients.'},
                {'type': 'image_url', 'image_url': {'url': photo, 'detail': 'low'}}
            ]}]
        }).encode(),
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            result = json.load(response)
        foods = json.loads(result['choices'][0]['message']['content'])['foods']
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise ValueError('OpenAI rejected this key. Check the key and its permissions.') from None
        if error.code == 429:
            raise ValueError('OpenAI reached a usage or rate limit. Check your API project.') from None
        raise ValueError('Photo recognition is temporarily unavailable.') from None
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        raise ValueError('Photo recognition is temporarily unavailable.') from None
    if not isinstance(foods, list):
        raise ValueError('Photo recognition returned an unexpected result.')
    names = dict.fromkeys(' '.join(food.split())[:100] for food in foods if isinstance(food, str) and food.strip())
    return list(names)[:4]


def analytics(con, uid, period, today, custom_start=None, custom_end=None):
    end = dt.date.fromisoformat(custom_end or today)
    if custom_start:
        start = dt.date.fromisoformat(custom_start)
    elif period == 'all':
        first = con.execute('SELECT MIN(date) FROM entries WHERE user_id=? AND date<=?', (uid,end.isoformat())).fetchone()[0]
        start = dt.date.fromisoformat(first) if first else end
    else:
        start = end - dt.timedelta(days=int(period)-1)
    if start > end or (end-start).days > 36524:
        raise ValueError('Choose an ordered date range within 100 years.')
    count_days=(end-start).days+1
    # Query six preceding days as well so the rolling window can cross the range boundary.
    history_start=start-dt.timedelta(days=max(6,count_days))
    history=[dict(r) for r in con.execute('SELECT date, SUM(calories) calories, SUM(protein) protein, SUM(carbs) carbs, SUM(fat) fat FROM entries WHERE user_id=? AND date BETWEEN ? AND ? GROUP BY date ORDER BY date',(uid,history_start.isoformat(),end.isoformat()))]
    rows=[r.copy() for r in history if start.isoformat()<=r['date']<=end.isoformat()]
    plans = [dict(row) for row in con.execute('SELECT * FROM nutrition_plans WHERE user_id=? AND start_date<=? ORDER BY start_date,id', (uid,end.isoformat()))]
    plan_index = 0
    applied = None
    for row in rows:
        while plan_index < len(plans) and plans[plan_index]['start_date'] <= row['date']:
            applied = plans[plan_index]
            plan_index += 1
        row['targets'] = {k: applied[k] for k in NUTRIENTS} if applied else None
    planned = {}
    for item in con.execute('SELECT date,item FROM planned_meals WHERE user_id=? AND date BETWEEN ? AND ?', (uid,start.isoformat(),end.isoformat())):
        totals = planned.setdefault(item['date'], dict.fromkeys(NUTRIENTS, 0))
        food = json.loads(item['item'])
        for key in NUTRIENTS:
            totals[key] += food[key]
    count=len(rows)
    averages={k:round(sum(r[k] for r in rows)/count,2) if count else None for k in NUTRIENTS}
    # Rolling mean uses logged dates within the trailing seven calendar days, never zero-fills gaps.
    for row in rows:
        low=(dt.date.fromisoformat(row['date'])-dt.timedelta(days=6)).isoformat()
        window=[r for r in history if low<=r['date']<=row['date']]
        row['rolling_calories']=round(sum(r['calories'] for r in window)/len(window),2)
        row['rolling_logged_days']=len(window)
    previous_end=start-dt.timedelta(days=1)
    previous_start=previous_end-dt.timedelta(days=count_days-1)
    previous=[r for r in history if previous_start.isoformat()<=r['date']<=previous_end.isoformat()]
    prev_avg={k:round(sum(r[k] for r in previous)/len(previous),2) if previous else None for k in NUTRIENTS}
    changes={k:round((averages[k]-prev_avg[k])/prev_avg[k]*100,1) if averages[k] is not None and prev_avg[k] not in (None,0) else None for k in NUTRIENTS}
    macro_energy={k:round(sum(r[k] for r in rows)*factor,2) for k,factor in [('protein',4),('carbs',4),('fat',9)]}
    return dict(days=rows,planned=planned,target_history=plans,averages=averages,logged_days=count,total_days=count_days,start=start.isoformat(),end=end.isoformat(),previous=dict(start=previous_start.isoformat(),end=previous_end.isoformat(),logged_days=len(previous),averages=prev_avg),changes=changes,macro_energy=macro_energy)


def search_foods(query):
    key = os.environ.get('USDA_API_KEY')
    if not key:
        return dict(foods=[f for f in FOODS if query.lower() in f['name'].lower()], mode='reference', message='Offline reference library. Add USDA_API_KEY on the server for live USDA search.')
    payload = json.dumps(dict(query=query,pageSize=15,dataType=['Foundation','SR Legacy'])).encode()
    req = urllib.request.Request('https://api.nal.usda.gov/fdc/v1/foods/search?api_key='+urllib.parse.quote(key), data=payload, headers={'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=12) as response:
            data = json.load(response)
    except Exception:
        raise ValueError('USDA search is unavailable. Try again or use manual nutrition entry.')
    foods=[]
    for food in data.get('foods',[]):
        values={n.get('nutrientId'):n.get('value',0) for n in food.get('foodNutrients',[])}
        if any(values.get(k) is None or k not in values for k in (1008,1003,1005,1004)):
            continue  # Missing nutrients are unknown, never silently zero-filled.
        foods.append(dict(name=food['description'],calories=values[1008],protein=values[1003],carbs=values[1005],fat=values[1004],external_id=str(food['fdcId']),source='USDA FoodData Central • FDC '+str(food['fdcId'])))
    return dict(foods=foods,mode='usda',message='USDA FoodData Central • values per 100 g. Incomplete nutrient profiles are excluded. Check the food and preparation method.')


def application(env, start_response):
    status = '200 OK'; headers=[]
    def respond(data, code='200 OK', extra=None, mime='application/json'):
        raw = json.dumps(data).encode() if mime == 'application/json' else data
        start_response(code, [('Content-Type',mime),('Content-Length',str(len(raw))),('X-Content-Type-Options','nosniff'),('Cache-Control','no-store'),('Referrer-Policy','same-origin'),('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; object-src 'none'; frame-ancestors 'self'")] + (extra or []))
        return [raw]
    path=env.get('PATH_INFO','/'); method=env['REQUEST_METHOD']
    if path in ('/','/static/app.js','/static/wellness.js','/static/style.css','/static/market-bowl.png') and method=='GET':
        file=ROOT/'static'/('index.html' if path=='/' else path.rsplit('/',1)[1])
        mime={'html':'text/html; charset=utf-8','css':'text/css','js':'text/javascript','png':'image/png'}[file.suffix[1:]]
        return respond(file.read_bytes(),mime=mime)
    if not path.startswith('/api/'):
        return respond({'error':'Not found'},'404 Not Found')
    try:
        if method not in ('GET','POST','PUT','DELETE'):
            return respond({'error':'Method not allowed'},'405 Method Not Allowed')
        if method != 'GET':
            origin=env.get('HTTP_ORIGIN')
            if origin and origin != env.get('wsgi.url_scheme','http')+'://'+env.get('HTTP_HOST',''):
                return respond({'error':'Cross-origin request rejected'},'403 Forbidden')
            if env.get('CONTENT_TYPE','').split(';')[0] != 'application/json':
                return respond({'error':'JSON required'},'415 Unsupported Media Type')
        length=int(env.get('CONTENT_LENGTH') or 0)
        if length>3000000:
            return respond({'error':'Request too large'},'413 Payload Too Large')
        body=json.loads(env['wsgi.input'].read(length) or '{}') if method!='GET' else {}
        if not isinstance(body,dict):
            raise ValueError('Expected a JSON object.')
        query=urllib.parse.parse_qs(env.get('QUERY_STRING',''))
        cookies=SimpleCookie(); cookies.load(env.get('HTTP_COOKIE',''))
        token=cookies['session'].value if 'session' in cookies else ''
        now=int(dt.datetime.now().timestamp())
        with connect() as con:
            user=con.execute('SELECT users.* FROM users JOIN sessions ON users.id=sessions.user_id WHERE token=? AND expires>?',(token,now)).fetchone()
            def start_session(uid):
                if token:
                    con.execute('DELETE FROM sessions WHERE token=?',(token,))
                new_token = secrets.token_urlsafe(32)
                con.execute('DELETE FROM sessions WHERE expires<=?',(now,))
                con.execute('INSERT INTO sessions VALUES (?,?,?)',(new_token,uid,now+604800))
                secure = '; Secure' if env.get('wsgi.url_scheme') == 'https' else ''
                return respond({'ok':True},extra=[('Set-Cookie',f'session={new_token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800{secure}')])

            if path == '/api/guest' and method == 'POST':
                if user and (body.get('demo') is not True or (user['is_guest'] and user['name'] == 'Demo')):
                    return respond({'ok':True})
                identity = hashlib.sha256(('guest|' + env.get('REMOTE_ADDR','local')).encode()).hexdigest()
                con.execute('DELETE FROM auth_attempts WHERE attempted<?',(now-900,))
                count = con.execute('SELECT COUNT(*) FROM auth_attempts WHERE identity=?',(identity,)).fetchone()[0]
                if count >= 12:
                    return respond({'error':'Too many guest sessions. Please wait 15 minutes.'}, '429 Too Many Requests')
                con.execute('INSERT INTO auth_attempts VALUES (?,?)',(identity,now))
                email = secrets.token_hex(20) + '@guest.nutritrack.invalid'
                created = dt.datetime.now(dt.timezone.utc).isoformat()
                uid = con.execute("INSERT INTO users(email,name,password,created_at,is_guest) VALUES (?,'Guest','',?,1)", (email,created)).lastrowid
                con.execute('INSERT INTO goals(user_id) VALUES (?)',(uid,))
                if body.get('demo') is True:
                    from seed_demo import populate
                    con.execute("UPDATE users SET name='Demo' WHERE id=?", (uid,))
                    populate(con, uid, created)
                return start_session(uid)

            if path in ('/api/register','/api/login') and method=='POST':
                email=str(body.get('email','')).strip().lower(); password=body.get('password','')
                if not isinstance(password,str) or len(password)>256:
                    raise ValueError('Invalid password.')
                identity=hashlib.sha256((env.get('REMOTE_ADDR','local')+'|'+email).encode()).hexdigest()
                con.execute('DELETE FROM auth_attempts WHERE attempted<?',(now-900,))
                attempts=con.execute('SELECT COUNT(*) FROM auth_attempts WHERE identity=?',(identity,)).fetchone()[0]
                if attempts>=10:
                    return respond({'error':'Too many attempts. Please wait 15 minutes.'},'429 Too Many Requests')
                con.execute('INSERT INTO auth_attempts VALUES (?,?)',(identity,now))
                if path=='/api/register':
                    name=str(body.get('name','')).strip()
                    if not name or len(name)>80 or '@' not in email or len(email)>254 or len(password)<8:
                        raise ValueError('Enter a name, valid email, and password of at least 8 characters.')
                    try:
                        uid=con.execute('INSERT INTO users(email,name,password,created_at) VALUES (?,?,?,?)',(email,name,password_hash(password),dt.datetime.now(dt.timezone.utc).isoformat())).lastrowid
                        con.execute('INSERT INTO goals(user_id) VALUES (?)',(uid,))
                    except sqlite3.IntegrityError:
                        raise ValueError('This email is already registered.')
                else:
                    found=con.execute('SELECT * FROM users WHERE email=?',(email,)).fetchone()
                    if not found or found['is_guest'] or not hmac.compare_digest(found['password'],password_hash(password,found['password'].split(':')[0])):
                        return respond({'error':'Email or password is incorrect.'},'401 Unauthorized')
                    uid=found['id']
                con.execute('DELETE FROM auth_attempts WHERE identity=?',(identity,))
                return start_session(uid)
            if not user:
                return respond({'error':'Please sign in.'},'401 Unauthorized')
            uid=user['id']
            if path=='/api/logout' and method=='POST':
                con.execute('DELETE FROM sessions WHERE token=?',(token,))
                return respond({'ok':True},extra=[('Set-Cookie','session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0')])
            if path=='/api/me' and method=='GET':
                units = user['measurement_units']
                if units is None:
                    profile = wellness.get_profile(con, uid)
                    units = profile['units'] if profile else 'us'
                return respond(dict(name=user['name'],email=None if user['is_guest'] else user['email'],
                                    demo_date=(con.execute('SELECT MAX(date) FROM entries WHERE user_id=?',(uid,)).fetchone()[0]
                                               if user['is_guest'] and user['name']=='Demo' else None),
                                    guest=bool(user['is_guest']),avatar=user['avatar'],units=units))
            if path == '/api/measurement-units' and method == 'PUT':
                units = body.get('units')
                if units not in ('metric', 'us'):
                    raise ValueError('Choose metric or US units.')
                con.execute('UPDATE users SET measurement_units=? WHERE id=?',(units,uid))
                return respond({'units': units})
            if path == '/api/avatar' and method == 'PUT':
                avatar = photo_value(body.get('avatar'))
                con.execute('UPDATE users SET avatar=? WHERE id=?',(avatar,uid))
                return respond({'avatar':avatar})
            if path == '/api/suggestions' and method == 'GET':
                day = valid_date(query.get('date', [dt.date.today().isoformat()])[0])
                return respond(wellness.suggestions(con, uid, day, query.get('meal', ['Lunch'])[0], FOODS, query.get('day') == ['1']))
            result = wellness.handle(con, uid, path, method, body, query, respond)
            if result is not None:
                return result
            if path=='/api/goals':
                today = dt.date.today().isoformat()
                if method=='PUT':
                    values = {k: number(body.get(k)) for k in NUTRIENTS}
                    if any(v <= 0 for v in values.values()):
                        raise ValueError('Goals must be greater than zero.')
                    wellness.save_targets(con, uid, values, today)
                elif method!='GET':
                    return respond({'error':'Method not allowed'},'405 Method Not Allowed')
                day = valid_date(query.get('date', [today])[0])
                targets = wellness.goals_at(con, uid, day)
                if query.get('date'):
                    return respond({'targets': targets})
                return respond(targets or dict(con.execute('SELECT calories,protein,carbs,fat FROM goals WHERE user_id=?',(uid,)).fetchone()))
            if path == '/api/photo-suggestions' and method == 'POST':
                return respond({'foods': suggest_foods(body.get('photo'), body.get('key'))})
            if path=='/api/portion' and method=='POST':
                converted=to_grams(body.get('quantity'),body.get('unit'),str(body.get('name','')),body.get('grams_per_unit'))
                per100=body.get('per100')
                if per100:
                    checked={k:number(per100.get(k)) for k in NUTRIENTS}
                    converted['nutrition']=calculate_nutrition(checked,converted['grams'])
                return respond(converted)
            if path=='/api/parse' and method=='POST':
                return respond(parse_food_input(body.get('text','')))
            if path=='/api/search' and method=='GET':
                q=query.get('q',[''])[0].strip()
                if len(q)>120: raise ValueError('Search is too long.')
                return respond(search_foods(q))
            if path=='/api/analytics' and method=='GET':
                period=query.get('period',['7'])[0]
                if period not in ('7','30','60','all','custom'): raise ValueError('Invalid analytics period.')
                custom_start=valid_date(query.get('start',[''])[0]) if period=='custom' else None
                custom_end=valid_date(query.get('end',[''])[0]) if period=='custom' else None
                return respond(analytics(con,uid,period,valid_date(query.get('today',[dt.date.today().isoformat()])[0]),custom_start,custom_end))
            if path=='/api/entries' and method=='GET':
                date=valid_date(query.get('date',[dt.date.today().isoformat()])[0])
                return respond([dict(r) for r in con.execute('SELECT * FROM entries WHERE user_id=? AND date=? ORDER BY id',(uid,date))])
            if path=='/api/entries' and method=='POST' or path.startswith('/api/entries/') and method=='PUT':
                date=valid_date(body.get('date')); meal=body.get('meal'); name=' '.join(str(body.get('name','')).split())
                if meal not in MEALS or not name or len(name)>200: raise ValueError('Enter a food name and choose a meal.')
                grams=number(body.get('grams'),10000)
                if grams<=0: raise ValueError('Portion must be greater than zero.')
                values=[number(body.get(k)) for k in NUTRIENTS]
                photo=photo_value(body.get('photo','')); source=str(body.get('source','Manual entry'))[:200]
                fields=(date,meal,name,grams,*values,photo,source)
                if method=='POST':
                    eid=con.execute('INSERT INTO entries(date,meal,name,grams,calories,protein,carbs,fat,photo,source,user_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',(*fields,uid)).lastrowid
                else:
                    eid=int(path.rsplit('/',1)[1])
                    result=con.execute('UPDATE entries SET date=?,meal=?,name=?,grams=?,calories=?,protein=?,carbs=?,fat=?,photo=?,source=? WHERE id=? AND user_id=?',(*fields,eid,uid))
                    if not result.rowcount: return respond({'error':'Entry not found'},'404 Not Found')
                quantity=number(body.get('quantity',grams),100000)
                unit=body.get('unit','g')
                if quantity<=0 or unit not in UNIT_NAMES:
                    raise ValueError('Enter a valid quantity and unit.')
                if unit in MASS_TO_GRAMS and abs(to_grams(quantity,unit,name)['grams']-grams)>.05:
                    raise ValueError('Portion weight does not match the quantity and unit.')
                stamp=dt.datetime.now(dt.timezone.utc).isoformat()
                con.execute("UPDATE entries SET quantity=?,unit=?,conversion_note=?,external_id=?,created_at=CASE WHEN created_at='' THEN ? ELSE created_at END,updated_at=? WHERE id=? AND user_id=?",(quantity,unit,str(body.get('conversion_note',''))[:300],str(body.get('external_id',''))[:80],stamp,stamp,eid,uid))
                return respond({'id':eid})
            if path.startswith('/api/entries/') and method=='DELETE':
                result=con.execute('DELETE FROM entries WHERE id=? AND user_id=?',(int(path.rsplit('/',1)[1]),uid))
                return respond({'ok':True} if result.rowcount else {'error':'Entry not found'},'200 OK' if result.rowcount else '404 Not Found')
            return respond({'error':'Not found'},'404 Not Found')
    except (ValueError, TypeError, KeyError) as error:
        return respond({'error':str(error) or 'Invalid request'},'400 Bad Request')
    except Exception:
        import traceback
        traceback.print_exc()
        return respond({'error':'An unexpected error occurred.'},'500 Internal Server Error')


init_db()

if __name__=='__main__':
    port=int(os.environ.get('PORT','5350'))
    host=os.environ.get('HOST','127.0.0.1')
    with make_server(host,port,application) as server:
        print(f'NutriTrack running at http://localhost:{port}',flush=True)
        server.serve_forever()
