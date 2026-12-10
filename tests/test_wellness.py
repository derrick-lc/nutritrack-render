import datetime as dt
import importlib
import unittest
from wellness import measurement_input, metrics, profile_input, proposed_plan
from wellness_store import goals_at, save_targets

# Reuse the existing HTTP harness without inheriting its test cases.
Harness = importlib.import_module('test_app').AppTest
EXAMPLE = dict(units='metric', sex='male', age=40, height_cm=180, weight=90, target=85,
               activity='moderate', goal='loss', eligible=True)


class WellnessTest(unittest.TestCase):
    setUp = Harness.setUp
    tearDown = Harness.tearDown
    request = Harness.request
    register = Harness.register

    def test_formulas_and_units(self):
        profile = profile_input(EXAMPLE)
        self.assertEqual(metrics(profile), dict(bmi=27.78,bmr=1830.0,tdee=2836.5,difference_kg=-5.0))
        female = profile_input(dict(EXAMPLE,sex='female',activity='sedentary'))
        self.assertEqual(metrics(female)['tdee'], 1996.8)
        us = profile_input(dict(EXAMPLE,units='us',feet=5,inches=10,weight=200,target=180,waist=32))
        self.assertAlmostEqual(us['height_cm'],177.8)
        self.assertAlmostEqual(us['weight_kg'],90.718474)
        self.assertAlmostEqual(us['waist_cm'],81.28)
        with self.assertRaises(ValueError):
            profile_input(dict(EXAMPLE,weight=float('nan')))
        with self.assertRaises(ValueError):
            measurement_input(dict(date='2025-02-29',units='metric',weight=42))

    def test_plan_eligibility_and_macro_balance(self):
        profile = profile_input(EXAMPLE)
        plan = proposed_plan(profile)
        self.assertLess(plan['calories'], plan['tdee'])
        self.assertAlmostEqual(plan['protein']*4+plan['carbs']*4+plan['fat']*9,plan['calories'],delta=.3)
        for changes in (dict(age=17),dict(eligible=False),dict(target=48),
                        dict(target_date=(dt.date.today()+dt.timedelta(days=2)).isoformat())):
            with self.assertRaises(ValueError):
                proposed_plan(profile_input(dict(EXAMPLE,**changes)))

    def test_profile_measurements_and_isolation(self):
        first = self.register()
        self.assertEqual(self.request('/api/profile','PUT',EXAMPLE)['status'],200)
        base = dict(units='metric',weight=90,date='2025-01-01',notes='first')
        row = self.request('/api/measurements','POST',base)['data']
        self.assertEqual(self.request('/api/measurements','POST',base)['status'],400)
        self.assertEqual(self.request('/api/measurements','POST',dict(base,weight=88,date='2025-01-05'))['status'],200)
        self.assertEqual(self.request('/api/measurements')['data'][-1]['rolling_kg'],89)
        self.register('different@example.com')
        self.assertIsNone(self.request('/api/profile')['data']['profile'])
        self.assertEqual(self.request('/api/measurements')['data'],[])
        self.assertEqual(self.request('/api/measurements/'+str(row['id']),'DELETE')['status'],404)
        self.cookie=first
        self.assertEqual(self.request('/api/measurements/'+str(row['id']),'PUT',dict(base,weight=92))['status'],200)
        self.assertEqual(self.request('/api/measurements/'+str(row['id']),'DELETE')['status'],200)

    def test_preview_then_apply_and_history(self):
        import app
        self.register()
        self.request('/api/profile','PUT',EXAMPLE)
        proposal=self.request('/api/plan','POST',{})['data']
        self.assertEqual(self.request('/api/plan')['data']['history'],[])
        self.assertEqual(self.request('/api/plan','POST',dict(proposal,apply=True,calories=500))['status'],400)
        self.assertEqual(self.request('/api/plan','POST',dict(proposal,apply=True))['status'],200)
        self.assertEqual(self.request('/api/goals')['data']['calories'],proposal['calories'])
        historical=dict(calories=2300,protein=120,carbs=250,fat=70)
        with app.connect() as con:
            uid=con.execute('SELECT id FROM users').fetchone()[0]
            save_targets(con,uid,historical,'2025-01-03')
            self.assertIsNone(goals_at(con,uid,'2025-01-02'))
            self.assertEqual(goals_at(con,uid,'2025-01-04'),historical)
        self.assertEqual(self.request('/api/goals')['data']['calories'],proposal['calories'])
        self.assertEqual(len(self.request('/api/plan')['data']['history']),2)

    def test_planned_food_is_separate_and_confirmation_is_idempotent(self):
        self.register()
        day=dt.date.today().isoformat()
        body=dict(date=day,meal='Breakfast',name='Oats',grams=45,calories=170,protein=6,carbs=30,fat=3)
        created=self.request('/api/planned','POST',body)['data']
        self.assertEqual(self.request('/api/entries?date='+day)['data'],[])
        path='/api/planned/'+str(created['id'])
        self.assertEqual(self.request(path,'PUT',dict(body,grams=50,calories=190))['status'],200)
        self.assertEqual(self.request(path,'POST')['status'],200)
        self.assertEqual(self.request(path,'POST')['status'],409)
        entries=self.request('/api/entries?date='+day)['data']
        self.assertEqual(len(entries),1)
        self.assertEqual(entries[0]['calories'],190)
        result=self.request('/api/analytics?period=7&today='+day)['data']
        self.assertEqual(result['planned'][day]['calories'],190)

    def test_suggestions_respect_diet_and_restrictions(self):
        self.register()
        self.request('/api/profile','PUT',dict(EXAMPLE,dietary='Vegan'))
        choices=self.request('/api/suggestions?day=1')['data']['items']
        self.assertEqual({row['meal'] for row in choices},{'Breakfast','Lunch','Dinner','Snacks'})
        self.assertFalse(any(any(word in row['name'].lower() for word in ['chicken','salmon','egg','yogurt']) for row in choices))
        self.request('/api/profile','PUT',dict(EXAMPLE,restrictions='Peanuts'))
        self.assertEqual(self.request('/api/suggestions')['data']['items'],[])


del Harness
