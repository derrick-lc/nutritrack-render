"""Authenticated wellness data. Every operation is scoped to the session user."""
import datetime as dt
import json
from wellness import NUTRIENTS, bounded, date_field, measurement_input, metrics, profile_input, proposed_plan, text_field

MEALS = ('Breakfast', 'Lunch', 'Dinner', 'Snacks')
SCHEMA = """
CREATE TABLE IF NOT EXISTS health_profiles (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    profile TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS body_measurements (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL, weight_kg REAL NOT NULL CHECK(weight_kg > 0),
    body_fat REAL, waist_cm REAL, notes TEXT NOT NULL,
    UNIQUE(user_id,date)
);
CREATE TABLE IF NOT EXISTS nutrition_plans (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL, end_date TEXT, goal TEXT NOT NULL, bmr REAL, tdee REAL,
    calories REAL NOT NULL, protein REAL NOT NULL, carbs REAL NOT NULL, fat REAL NOT NULL,
    method TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS plan_user_start ON nutrition_plans(user_id,start_date,id);
CREATE TABLE IF NOT EXISTS planned_meals (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    date TEXT NOT NULL, meal TEXT NOT NULL, item TEXT NOT NULL,
    consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS planned_user_date ON planned_meals(user_id,date);
"""


def save_targets(con, uid, targets, day, proposal=None):
    proposal = proposal or {}
    con.execute("""INSERT INTO nutrition_plans
        (user_id,start_date,goal,bmr,tdee,calories,protein,carbs,fat,method)
        VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (uid, day, proposal.get('goal', 'manual'), proposal.get('bmr'), proposal.get('tdee'),
                 *(targets[k] for k in NUTRIENTS), proposal.get('method', 'User-defined targets')))
    history = con.execute('SELECT id,start_date FROM nutrition_plans WHERE user_id=? ORDER BY start_date,id', (uid,)).fetchall()
    for index, row in enumerate(history):
        end = history[index+1]['start_date'] if index+1 < len(history) else None
        con.execute('UPDATE nutrition_plans SET end_date=? WHERE id=?', (end, row['id']))
    active = goals_at(con, uid, day)
    con.execute('UPDATE goals SET calories=?,protein=?,carbs=?,fat=?,updated_at=CURRENT_TIMESTAMP WHERE user_id=?',
                (*(active[k] for k in NUTRIENTS), uid))


def goals_at(con, uid, day):
    row = con.execute('''SELECT calories,protein,carbs,fat FROM nutrition_plans
        WHERE user_id=? AND start_date<=? ORDER BY start_date DESC,id DESC LIMIT 1''', (uid, day)).fetchone()
    return dict(row) if row else None


def get_profile(con, uid):
    row = con.execute('SELECT profile FROM health_profiles WHERE user_id=?', (uid,)).fetchone()
    return json.loads(row[0]) if row else None


def measurement_rows(con, uid):
    rows = [dict(r) for r in con.execute('SELECT id,date,weight_kg,body_fat,waist_cm,notes FROM body_measurements WHERE user_id=? ORDER BY date', (uid,))]
    window = []
    for row in rows:
        day = dt.date.fromisoformat(row['date'])
        window = [point for point in window if (day - point[0]).days < 7]
        window.append((day, row['weight_kg']))
        row['rolling_kg'] = round(sum(point[1] for point in window) / len(window), 3)
    return rows


def meal_item(body):
    name = text_field(body.get('name'), 200)
    if not name:
        raise ValueError('Enter a food name.')
    return dict(name=name, grams=bounded(body.get('grams'), .001, 10000, 'portion in grams'),
                source=text_field(body.get('source', 'Manual entry'), 200),
                **{key: bounded(body.get(key), 0, 100000, key) for key in NUTRIENTS})


def handle(con, uid, path, method, body, query, respond):
    today = dt.date.today().isoformat()
    if path == '/api/profile':
        if method == 'PUT':
            profile = profile_input(body)
            con.execute('''INSERT INTO health_profiles(user_id,profile) VALUES(?,?)
                ON CONFLICT(user_id) DO UPDATE SET profile=excluded.profile,updated_at=CURRENT_TIMESTAMP''',
                        (uid, json.dumps(profile)))
        elif method == 'DELETE':
            con.execute('DELETE FROM health_profiles WHERE user_id=?', (uid,))
            return respond({'ok': True})
        elif method != 'GET':
            return None
        profile = get_profile(con, uid)
        return respond({'profile': profile, 'metrics': metrics(profile) if profile else None})

    if path == '/api/plan':
        if method == 'GET':
            history = [dict(r) for r in con.execute('SELECT * FROM nutrition_plans WHERE user_id=? ORDER BY start_date DESC,id DESC', (uid,))]
            return respond({'history': history})
        if method == 'POST':
            profile = get_profile(con, uid)
            if not profile:
                raise ValueError('Save your health profile before generating a plan.')
            candidate = dict(profile)
            if body.get('use_latest') is True:
                latest = con.execute('SELECT weight_kg FROM body_measurements WHERE user_id=? AND date<=? ORDER BY date DESC LIMIT 1', (uid, today)).fetchone()
                if latest:
                    candidate['weight_kg'] = latest[0]
            proposal = proposed_plan(candidate)
            if body.get('apply') is True:
                expected = {key: bounded(body.get(key), 0, 100000, key) for key in NUTRIENTS}
                if any(expected[key] != proposal[key] for key in NUTRIENTS):
                    raise ValueError('Your plan changed. Preview it again before applying.')
                save_targets(con, uid, proposal, today, proposal=proposal)
            return respond(proposal)

    if path == '/api/measurements' and method == 'GET':
        return respond(measurement_rows(con, uid))
    if path == '/api/measurements' and method == 'POST' or path.startswith('/api/measurements/') and method in ('PUT','DELETE'):
        entry_id = int(path.rsplit('/',1)[1]) if method != 'POST' else None
        if entry_id is not None and not con.execute('SELECT 1 FROM body_measurements WHERE id=? AND user_id=?', (entry_id, uid)).fetchone():
            return respond({'error': 'Measurement not found.'}, '404 Not Found')
        if method == 'DELETE':
            con.execute('DELETE FROM body_measurements WHERE id=? AND user_id=?', (entry_id, uid))
            return respond({'ok': True})
        row = measurement_input(body)
        if row['date'] > today:
            raise ValueError('A measurement date cannot be in the future.')
        if con.execute('SELECT 1 FROM body_measurements WHERE user_id=? AND date=? AND id<>?', (uid, row['date'], entry_id or -1)).fetchone():
            raise ValueError('A measurement already exists on this date. Edit it to make a correction.')
        if method == 'POST':
            entry_id = con.execute('INSERT INTO body_measurements(user_id,date,weight_kg,body_fat,waist_cm,notes) VALUES(?,?,?,?,?,?)', (uid,*row.values())).lastrowid
        else:
            con.execute('UPDATE body_measurements SET date=?,weight_kg=?,body_fat=?,waist_cm=?,notes=? WHERE id=? AND user_id=?', (*row.values(),entry_id,uid))
        return respond({'id': entry_id})

    if path == '/api/planned' and method == 'GET':
        day = date_field(query.get('date', [today])[0])
        return respond([dict(id=r['id'], date=r['date'], meal=r['meal'], consumed_at=r['consumed_at'], **json.loads(r['item']))
                        for r in con.execute('SELECT * FROM planned_meals WHERE user_id=? AND date=? ORDER BY id', (uid, day))])
    if path == '/api/planned' and method == 'POST':
        item = meal_item(body)
        day, meal = date_field(body.get('date')), body.get('meal')
        if meal not in MEALS:
            raise ValueError('Choose a meal.')
        entry_id = con.execute('INSERT INTO planned_meals(user_id,date,meal,item) VALUES(?,?,?,?)', (uid,day,meal,json.dumps(item))).lastrowid
        return respond({'id':entry_id})
    if path.startswith('/api/planned/') and method in ('PUT','DELETE','POST'):
        entry_id = int(path.rsplit('/',1)[1])
        row = con.execute('SELECT * FROM planned_meals WHERE id=? AND user_id=?', (entry_id,uid)).fetchone()
        if not row:
            return respond({'error':'Planned food not found.'},'404 Not Found')
        if method == 'DELETE':
            con.execute('DELETE FROM planned_meals WHERE id=? AND user_id=?',(entry_id,uid))
        elif method == 'PUT':
            if row['consumed_at']:
                raise ValueError('Edit consumed food in the Food Diary.')
            con.execute('UPDATE planned_meals SET item=? WHERE id=? AND user_id=?',(json.dumps(meal_item(body)),entry_id,uid))
        else:
            updated = con.execute('UPDATE planned_meals SET consumed_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND consumed_at IS NULL',(entry_id,uid))
            if not updated.rowcount:
                return respond({'error':'Already logged.'},'409 Conflict')
            item = json.loads(row['item'])
            con.execute('''INSERT INTO entries(user_id,date,meal,name,grams,quantity,unit,calories,protein,carbs,fat,source)
                VALUES(?,?,?,?,?,?,'g',?,?,?,?,?)''',
                        (uid,row['date'],row['meal'],item['name'],item['grams'],item['grams'],
                         *(item[k] for k in NUTRIENTS),item['source']))
        return respond({'ok':True})
    return None


def suggestions(con, uid, day, meal, catalog, whole_day=False):
    profile = get_profile(con, uid) or {}
    if profile.get('restrictions') or (profile and (profile['age'] < 18 or not profile['eligible'])):
        return {'items': [], 'message': 'Automatic suggestions are paused for this profile. You can add foods you have checked yourself.'}
    if profile.get('dietary') not in (None, '', 'Vegetarian', 'Vegan'):
        return {'items': [], 'message': 'Add foods manually for this dietary preference.'}
    targets = goals_at(con, uid, day)
    if not targets and day >= dt.date.today().isoformat():
        targets = dict(con.execute('SELECT calories,protein,carbs,fat FROM goals WHERE user_id=?', (uid,)).fetchone())
    if not targets:
        return {'items': [], 'message': 'There are no saved targets for this historical date.'}
    consumed = con.execute('SELECT SUM(calories),SUM(protein),SUM(carbs),SUM(fat) FROM entries WHERE user_id=? AND date=?',(uid,day)).fetchone()
    remaining = {key: max(0, targets[key] - (0 if whole_day else (consumed[index] or 0))) for index,key in enumerate(NUTRIENTS)}
    choices = {
        'Breakfast': [(4,45), (5,150), (2,100), (3,118), (12,55)],
        'Lunch': [(0,120), (11,120), (1,150), (6,120), (10,75)],
        'Dinner': [(7,120), (11,140), (14,180), (6,120), (1,170)],
        'Snacks': [(8,180), (5,130), (9,28), (3,118)],
    }
    restricted = {0,7} if profile.get('dietary') == 'Vegetarian' else {0,2,5,7,12,13} if profile.get('dietary') == 'Vegan' else set()
    def options(category):
        result = []
        for index, grams in choices[category]:
            if index in restricted:
                continue
            food = catalog[index]
            row = dict(name=food['name'], grams=grams, meal=category, source=food['source'],
                       **{k: round(food[k] * grams / 100, 2) for k in NUTRIENTS})
            row['reason'] = 'Compare this portion with your remaining targets.'
            result.append(row)
        return result

    def score(row, budget):
        return sum((min(row[k],budget[k]) / max(targets[k],1) -
                    .45 * max(0,row[k]-budget[k]) / max(targets[k],1))
                   * (1.65 if k == 'protein' and profile.get('goal') in ('muscle','gain') else 1)
                   for k in NUTRIENTS)

    if whole_day:
        result = []
        for category, share in zip(MEALS, (.25,.30,.33,.12)):
            budget = {key: targets[key] * share for key in NUTRIENTS}
            available = options(category)
            first = max(available, key=lambda item: score(item,budget))
            result.append(first)
            leftover = {key: max(0,budget[key]-first[key]) for key in NUTRIENTS}
            others = [item for item in available if item is not first]
            if others:
                result.append(max(others,key=lambda item: score(item,leftover)))
        return {'items': result, 'message': 'Example foods for each meal. Edit portions and add other foods to build a full day.'}
    if meal not in MEALS:
        raise ValueError('Choose a meal.')
    items = sorted(options(meal), key=lambda item: score(item,remaining), reverse=True)[:3]
    for item in items:
        if remaining['protein'] >= 10 and item['protein'] >= 8:
            item['reason'] = 'Provides protein toward your remaining target.'
        if remaining['calories'] > 0 and item['calories'] <= remaining['calories']:
            item['reason'] += ' This portion fits the remaining calorie estimate.'
    return {'items': items, 'message': 'Flexible ideas based on logged intake and saved targets. Portion values are estimates.'}
