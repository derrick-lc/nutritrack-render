"""Profile conversions and conservative adult-only planning estimates."""
import datetime as dt
import math

LB_KG = .45359237
ACTIVITY = dict(sedentary=1.2, light=1.375, moderate=1.55, very=1.725, extra=1.9)
GOALS = ('loss', 'maintenance', 'gain', 'muscle')
NUTRIENTS = ('calories', 'protein', 'carbs', 'fat')


def bounded(value, low, high, name):
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f'Enter a valid {name}.') from None
    if isinstance(value, bool) or not math.isfinite(result) or not low <= result <= high:
        raise ValueError(f'{name.capitalize()} must be between {low} and {high}.')
    return result


def metric_weight(value, units):
    return bounded(bounded(value, 1, 1500, 'weight') * (LB_KG if units == 'us' else 1), 20, 500, 'weight in kg')


def optional(value, callback):
    return None if value in ('', None) else callback(value)


def text_field(value, limit):
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f'Text must be at most {limit} characters.')
    return value.strip()


def date_field(value):
    if not isinstance(value, str):
        raise ValueError('Enter a valid date.')
    return dt.date.fromisoformat(value).isoformat()


def profile_input(body):
    units = body.get('units')
    sex, activity, goal = body.get('sex'), body.get('activity'), body.get('goal')
    if units not in ('metric', 'us') or sex not in ('female', 'male') or activity not in ACTIVITY or goal not in GOALS:
        raise ValueError('Select measurement units, equation, activity and goal.')
    age = bounded(body.get('age'), 13, 120, 'age')
    if age != int(age):
        raise ValueError('Enter age in whole years.')
    height = body.get('height_cm')
    if units == 'us':
        height = (12 * bounded(body.get('feet'), 2, 8, 'feet') + bounded(body.get('inches'), 0, 11.999, 'inches')) * 2.54
    eligible = body.get('eligible') is True
    return dict(
        age=int(age), sex=sex, activity=activity, goal=goal, units=units, eligible=eligible,
        height_cm=bounded(height, 100, 250, 'height in cm'),
        weight_kg=metric_weight(body.get('weight'), units),
        target_kg=metric_weight(body.get('target'), units),
        target_date=optional(body.get('target_date'), date_field),
        body_fat=optional(body.get('body_fat'), lambda x: bounded(x, 1, 85, 'body fat percentage')),
        waist_cm=optional(body.get('waist'), lambda x: waist(x, units)),
        dietary=text_field(body.get('dietary', ''), 300),
        restrictions=text_field(body.get('restrictions', ''), 300),
    )


def waist(value, units):
    raw = bounded(value, 1, 320, 'waist')
    return bounded(raw * (2.54 if units == 'us' else 1), 25, 320, 'waist in cm')


def metrics(profile):
    weight, height = profile['weight_kg'], profile['height_cm']
    bmi = weight / (height / 100) ** 2
    result = dict(bmi=None, bmr=None, tdee=None, difference_kg=round(profile['target_kg'] - weight, 2))
    if profile['age'] >= 18:
        rest = 10 * weight + 6.25 * height - 5 * profile['age'] + (5 if profile['sex'] == 'male' else -161)
        result.update(bmi=round(bmi, 2), bmr=round(rest, 1), tdee=round(rest * ACTIVITY[profile['activity']], 1))
    return result


def proposed_plan(profile, today=None):
    today = today or dt.date.today()
    if profile['age'] < 18 or not profile['eligible']:
        raise ValueError('Automated plans are for eligible adults. Ask a qualified healthcare professional for individualized targets.')
    goal = profile['goal']
    current, target, height = profile['weight_kg'], profile['target_kg'], profile['height_cm'] / 100
    if min(current, target) / height ** 2 < 18.5 or (goal == 'loss' and current / height ** 2 < 25):
        raise ValueError('This weight goal needs individual review. Ask a qualified healthcare professional about a suitable target.')
    if (goal == 'loss' and target >= current) or (goal in ('gain', 'muscle') and target <= current):
        raise ValueError('Choose a target weight in the direction of your selected goal.')
    values = metrics(profile)
    maintenance = values['tdee']
    shift = {'loss': -min(300, maintenance * .10), 'maintenance': 0, 'gain': 250, 'muscle': 200}[goal]
    calories = round((maintenance + shift) / 10) * 10
    if calories < max(1500, values['bmr']):
        if goal == 'loss' or calories < 1500:
            raise ValueError('This estimate falls outside the automatic planner’s range. Ask a qualified healthcare professional about a suitable target.')
    weekly = abs(calories - maintenance) * 7 / 7700 if goal != 'maintenance' else 0
    change = abs(target - current)
    timeframe = [math.ceil(change / (weekly * 1.25)), math.ceil(change / (weekly * .75))] if weekly else None
    if profile.get('target_date'):
        days = (dt.date.fromisoformat(profile['target_date']) - today).days
        if days <= 0 or (timeframe and days < timeframe[0] * 7):
            raise ValueError('Choose a later target date or leave it blank. The planner does not increase the deficit or surplus to meet a deadline.')
    protein_share = .25 if goal == 'muscle' else .20
    fat_share = .30
    protein = round(calories * protein_share / 4, 1)
    fat = round(calories * fat_share / 9, 1)
    carbs = round((calories - protein * 4 - fat * 9) / 4, 1)
    return dict(**values, calories=calories, protein=protein, carbs=carbs, fat=fat,
                goal=goal, maintenance=maintenance, adjustment=round(calories-maintenance),
                weekly_kg=[round(weekly * .75, 2), round(weekly * 1.25, 2)] if weekly else None,
                weeks=timeframe,
                method=f'Mifflin–St Jeor × activity factor. Protein {protein_share:.0%}, fat {fat_share:.0%}, remaining energy from carbohydrates.')


def measurement_input(body):
    units = body.get('units')
    if units not in ('metric', 'us'):
        raise ValueError('Choose metric or US units.')
    return dict(date=date_field(body.get('date')), weight_kg=metric_weight(body.get('weight'), units),
                body_fat=optional(body.get('body_fat'), lambda x: bounded(x, 1, 85, 'body fat percentage')),
                waist_cm=optional(body.get('waist'), lambda x: waist(x, units)),
                notes=text_field(body.get('notes', ''), 500))
