import base64
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import app


class AppTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.old_db=app.DB
        app.DB=Path(self.temp.name)/'test.sqlite3'
        app.init_db()
        self.cookie=''

    def tearDown(self):
        app.DB=self.old_db
        self.temp.cleanup()

    def request(self,path,method='GET',body=None,cookie=None,origin=None):
        route,_,query=path.partition('?')
        raw=json.dumps(body or {}).encode()
        env={'PATH_INFO':route,'QUERY_STRING':query,'REQUEST_METHOD':method,'CONTENT_LENGTH':str(len(raw)),'CONTENT_TYPE':'application/json','wsgi.input':io.BytesIO(raw),'wsgi.url_scheme':'http','HTTP_HOST':'localhost:5350','HTTP_COOKIE':self.cookie if cookie is None else cookie}
        if origin: env['HTTP_ORIGIN']=origin
        result={}
        def start(status,headers):
            result['status']=int(status.split()[0]); result['headers']=dict(headers)
        output=b''.join(app.application(env,start))
        result['data']=json.loads(output) if result['headers']['Content-Type']=='application/json' else output
        if 'Set-Cookie' in result['headers']: self.cookie=result['headers']['Set-Cookie'].split(';')[0]
        return result

    def register(self,email='one@example.com'):
        self.cookie=''  # Each account is registered from a separate browser session.
        r=self.request('/api/register','POST',dict(name='Test User',email=email,password='password123'))
        self.assertEqual(r['status'],200)
        return self.cookie

    def entry(self,**changes):
        value=dict(name='Chicken',date='2026-11-26',meal='Lunch',grams=150,calories=247.5,protein=46.5,carbs=0,fat=5.4)
        value.update(changes)
        return value

    def test_authentication_password_and_expiry(self):
        self.assertEqual(self.request('/api/me')['status'],401)
        self.register()
        with app.connect() as c:
            hashed=c.execute('SELECT password FROM users').fetchone()[0]
            self.assertNotIn('password123',hashed)
        self.assertEqual(self.request('/api/me')['data']['name'],'Test User')
        self.request('/api/logout','POST')
        self.assertEqual(self.request('/api/me')['status'],401)
        self.assertEqual(self.request('/api/login','POST',dict(email='one@example.com',password='wrong'))['status'],401)
        self.assertEqual(self.request('/api/login','POST',dict(email='one@example.com',password='password123'))['status'],200)
        with app.connect() as c: c.execute('UPDATE sessions SET expires=0')
        self.assertEqual(self.request('/api/me')['status'],401)

    def test_guests_keep_diaries_and_avatars_private(self):
        owner = self.register()
        self.assertEqual(self.request('/api/entries','POST',self.entry())['status'],200)
        self.cookie = ''
        self.assertEqual(self.request('/api/guest','POST')['status'],200)
        guest_cookie = self.cookie
        me = self.request('/api/me')['data']
        self.assertTrue(me['guest'])
        self.assertIsNone(me['email'])
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'],[])
        self.assertEqual(self.request('/api/entries','POST',self.entry(name='Guest meal'))['status'],200)
        image = 'data:image/png;base64,' + base64.b64encode(b'\x89PNG\r\n\x1a\n').decode()
        self.assertEqual(self.request('/api/avatar','PUT',{'avatar':image})['status'],200)
        self.assertEqual(self.request('/api/me')['data']['avatar'],image)
        self.assertEqual(self.request('/api/me',cookie=owner)['data']['avatar'],'')
        self.assertEqual(self.request('/api/guest','POST')['status'],200)
        self.assertEqual(self.cookie,guest_cookie)
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'][0]['name'],'Guest meal')
        self.assertEqual(self.request('/api/logout','POST')['status'],200)
        self.assertEqual(self.request('/api/me',cookie=guest_cookie)['status'],401)

    def test_crud_and_account_isolation(self):
        first=self.register()
        eid=self.request('/api/entries','POST',self.entry())['data']['id']
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'][0]['protein'],46.5)
        second=self.register('two@example.com')
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'],[])
        self.assertEqual(self.request('/api/entries/'+str(eid),'PUT',self.entry())['status'],404)
        self.assertEqual(self.request('/api/entries/'+str(eid),'DELETE')['status'],404)
        self.cookie=first
        self.assertEqual(self.request('/api/entries/'+str(eid),'PUT',self.entry(date='2026-11-25',grams=200))['status'],200)
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'],[])
        self.assertEqual(len(self.request('/api/entries?date=2026-11-25')['data']),1)
        self.assertEqual(self.request('/api/entries/'+str(eid),'DELETE')['status'],200)
        self.assertEqual(self.request('/api/entries?date=2026-11-25')['data'],[])

    def test_analytics_missing_days_and_zero_logged_day(self):
        self.register()
        self.request('/api/entries','POST',self.entry(date='2026-11-20',calories=100))
        self.request('/api/entries','POST',self.entry(date='2026-11-26',calories=300))
        result=self.request('/api/analytics?period=7&today=2026-11-26')['data']
        self.assertEqual(result['total_days'],7)
        self.assertEqual(result['logged_days'],2)
        self.assertEqual(result['averages']['calories'],200)
        self.assertEqual(len(result['days']),2)
        self.request('/api/entries','POST',self.entry(date='2026-11-25',calories=0))
        result=self.request('/api/analytics?period=7&today=2026-11-26')['data']
        self.assertEqual(result['logged_days'],3)
        self.assertEqual(result['averages']['calories'],133.33)
        self.assertEqual(self.request('/api/analytics?period=all&today=2026-11-26')['data']['start'],'2026-11-20')

    def test_persistence_and_goals_isolation(self):
        first=self.register()
        self.request('/api/entries','POST',self.entry())
        goals=dict(calories=2200,protein=120,carbs=260,fat=70)
        self.assertEqual(self.request('/api/goals','PUT',goals)['data'],goals)
        app.init_db()
        self.assertEqual(len(self.request('/api/entries?date=2026-11-26')['data']),1)
        self.register('other@example.com')
        self.assertEqual(self.request('/api/goals')['data']['calories'],2000)
        self.cookie=first
        self.assertEqual(self.request('/api/goals')['data'],goals)

    def test_validation_and_cross_origin(self):
        self.register()
        for value in [self.entry(grams=-1),self.entry(calories=float('nan')),self.entry(meal='Invalid'),self.entry(date='2026-02-30'),self.entry(name=''),self.entry(photo='data:image/svg+xml;base64,AAAA')]:
            self.assertEqual(self.request('/api/entries','POST',value)['status'],400)
        self.assertEqual(self.request('/api/entries','POST',self.entry(),origin='https://evil.example')['status'],403)
        self.assertEqual(self.request('/api/goals','PUT',dict(calories=0,protein=1,carbs=1,fat=1))['status'],400)
        self.assertEqual(self.request('/api/analytics?period=99')['status'],400)

    def test_photo_roundtrip(self):
        self.register()
        photo='data:image/png;base64,'+base64.b64encode(b'\x89PNG\r\n\x1a\nexample').decode()
        self.assertEqual(self.request('/api/entries','POST',self.entry(photo=photo))['status'],200)
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'][0]['photo'],photo)

    def test_offline_and_usda_mapping(self):
        with patch.dict('os.environ',{},clear=True):
            result=app.search_foods('chicken')
            self.assertEqual(result['mode'],'reference')
            self.assertEqual(result['foods'][0]['calories'],165)
        class Response:
            def __enter__(self): return io.StringIO(json.dumps({'foods':[{'description':'Test food','fdcId':123,'foodNutrients':[{'nutrientId':1008,'value':150},{'nutrientId':1003,'value':12},{'nutrientId':1005,'value':10},{'nutrientId':1004,'value':3}]}]}))
            def __exit__(self,*args): pass
        with patch.dict('os.environ',{'USDA_API_KEY':'test'}),patch('urllib.request.urlopen',return_value=Response()):
            result=app.search_foods('test')
            self.assertEqual(result['mode'],'usda')
            self.assertEqual(result['foods'][0]['protein'],12)
        with patch.dict('os.environ',{'USDA_API_KEY':'test'}),patch('urllib.request.urlopen',side_effect=OSError()):
            with self.assertRaises(ValueError): app.search_foods('test')

    def test_portions_and_parsing(self):
        self.register()
        examples=[('150g chicken breast',150,'g','chicken breast'),('2 eggs',2,'piece','egg'),('200g cooked rice',200,'g','white rice, cooked'),('1 banana',1,'piece','banana'),('250ml whole milk',250,'ml','milk, whole')]
        for text,qty,unit,food in examples:
            parsed=self.request('/api/parse','POST',{'text':text})['data']
            self.assertEqual((parsed['quantity'],parsed['unit'],parsed['query']),(qty,unit,food))
        portion=self.request('/api/portion','POST',dict(quantity=150,unit='g',name='Chicken breast, cooked',per100=dict(calories=165,protein=31,carbs=0,fat=3.6)))['data']
        self.assertEqual(portion['nutrition']['calories'],247.5)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=250,unit='ml',name='Milk, whole'))['data']['grams'],257.5)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=2,unit='piece',name='Egg, whole'))['data']['grams'],100)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=10,unit='ml',name='Unknown food'))['status'],400)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=2,unit='piece',name='Egg noodles'))['status'],400)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=2,unit='serving',name='Custom food',grams_per_unit=85))['data']['grams'],170)
        self.assertEqual(self.request('/api/portion','POST',dict(quantity=.2,unit='kg',name='Rice'))['data']['grams'],200)
        for text in ['-5g rice','0 eggs','2']:
            self.assertEqual(self.request('/api/parse','POST',{'text':text})['status'],400)

    def test_us_weight_and_volume(self):
        self.register()
        for text, amount, unit in [
            ('½ cup cooked rice', .5, 'cup'), ('1 1/2 tbsp olive oil', 1.5, 'tbsp'),
            ('8 fluid ounces of whole milk', 8, 'fl oz'), ('1 lb chicken', 1, 'lb'),
            ('2 eggs', 2, 'piece'),
        ]:
            parsed = self.request('/api/parse', 'POST', {'text': text})['data']
            self.assertEqual((parsed['quantity'], parsed['unit']), (amount, unit))

        for quantity, unit, name, grams in [
            (1, 'lb', 'Chicken breast', 453.5924), (1, 'oz', 'Chicken breast', 28.3495),
            (.5, 'cup', 'White rice, cooked', 79), (8, 'fl oz', 'Milk, whole', 243.6859),
        ]:
            result = self.request('/api/portion', 'POST', dict(quantity=quantity, unit=unit, name=name))
            self.assertEqual(result['status'], 200)
            self.assertAlmostEqual(result['data']['grams'], grams, places=3)

        body = dict(quantity=2, unit='tbsp', name='Custom spread')
        invalid = self.request('/api/portion', 'POST', body)
        self.assertEqual(invalid['status'], 400)
        self.assertIn('mL', invalid['data']['error'])
        valid = self.request('/api/portion', 'POST', dict(body, grams_per_unit=15))
        self.assertEqual(valid['data']['grams'], 30)
        result = self.request('/api/entries', 'POST', self.entry(grams=30, quantity=2, unit='tbsp'))
        self.assertEqual(result['status'], 200)
        saved = self.request('/api/entries?date=2026-11-26')['data'][0]
        self.assertEqual((saved['quantity'], saved['unit'], saved['grams']), (2, 'tbsp', 30))

    def test_custom_period_comparison_and_rolling(self):
        self.register()
        for date,cal in [('2026-11-13',100),('2026-11-19',300),('2026-11-20',600),('2026-11-26',200)]:
            self.request('/api/entries','POST',self.entry(date=date,calories=cal))
        r=self.request('/api/analytics?period=custom&start=2026-11-20&end=2026-11-26')['data']
        self.assertEqual(r['averages']['calories'],400)
        self.assertEqual(r['previous']['averages']['calories'],200)
        self.assertEqual(r['changes']['calories'],100)
        self.assertEqual(r['days'][0]['rolling_calories'],450)
        self.assertEqual(r['days'][1]['rolling_calories'],400)
        self.assertEqual(self.request('/api/analytics?period=custom&start=2026-11-26&end=2026-11-20')['status'],400)

    def test_additive_migration_preserves_entries(self):
        self.register()
        self.request('/api/entries','POST',self.entry())
        app.init_db()
        with app.connect() as c:
            self.assertEqual(c.execute('PRAGMA user_version').fetchone()[0],5)
        self.assertEqual(len(self.request('/api/entries?date=2026-11-26')['data']),1)

    def test_login_throttle_and_unit_integrity(self):
        self.register()
        self.assertEqual(self.request('/api/entries','POST',self.entry(quantity=2,unit='kg'))['status'],400)
        self.assertEqual(self.request('/api/entries?date=2026-11-26')['data'],[])
        self.request('/api/logout','POST')
        for _ in range(10):
            self.assertEqual(self.request('/api/login','POST',dict(email='one@example.com',password='incorrect'))['status'],401)
        self.assertEqual(self.request('/api/login','POST',dict(email='one@example.com',password='incorrect'))['status'],429)

    def test_incomplete_usda_nutrients_are_not_zero(self):
        class Response:
            def __enter__(self): return io.StringIO(json.dumps({'foods':[{'description':'Incomplete','fdcId':1,'foodNutrients':[{'nutrientId':1008,'value':10}]}]}))
            def __exit__(self,*args): pass
        with patch.dict('os.environ',{'USDA_API_KEY':'test'}),patch('urllib.request.urlopen',return_value=Response()):
            self.assertEqual(app.search_foods('test')['foods'],[])

    def test_empty_analytics(self):
        self.register()
        r=self.request('/api/analytics?period=30&today=2026-11-26')['data']
        self.assertEqual(r['averages']['calories'],None)
        self.assertEqual(r['logged_days'],0)
        self.assertEqual(r['total_days'],30)


if __name__=='__main__': unittest.main()
