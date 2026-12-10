"""Input normalization and explicit, food-specific measurement conversion."""
import re
import math

# Approximate edible weights and density references for the local demo library.
# The user sees and may edit each assumption before confirming an entry.
PORTIONS = {
    'egg': dict(piece=50, serving=50),
    'banana': dict(piece=118, serving=118),
    'apple': dict(piece=182, serving=182),
    'avocado': dict(piece=150, serving=150),
    'milk': dict(density=1.03, serving=244),
    'olive oil': dict(density=.91, serving=13.5),
    'cooked white rice': dict(density=158 / 236.5882365),
    'bread': dict(piece=28, serving=28),
}
ALIASES = {'eggs':'egg','bananas':'banana','apples':'apple','chicken':'chicken breast','cooked rice':'white rice, cooked','whole milk':'milk, whole'}
MASS_TO_GRAMS = {'g': 1, 'kg': 1000, 'oz': 28.349523125, 'lb': 453.59237}
VOLUME_TO_ML = {
    'ml': 1, 'tsp': 4.92892159375, 'tbsp': 14.78676478125,
    'fl oz': 29.5735295625, 'cup': 236.5882365,
    'pt': 473.176473, 'qt': 946.352946, 'gal': 3785.411784,
}
UNIT_NAMES = {
    'g': ('g', 'gram', 'grams'), 'kg': ('kg', 'kilogram', 'kilograms'),
    'oz': ('oz', 'ounce', 'ounces'), 'lb': ('lb', 'lbs', 'pound', 'pounds'),
    'ml': ('ml', 'milliliter', 'milliliters'),
    'tsp': ('tsp', 'teaspoon', 'teaspoons'),
    'tbsp': ('tbsp', 'tablespoon', 'tablespoons'),
    'fl oz': ('fl oz', 'floz', 'fluid ounce', 'fluid ounces'),
    'cup': ('cup', 'cups'), 'pt': ('pt', 'pint', 'pints'),
    'qt': ('qt', 'quart', 'quarts'), 'gal': ('gal', 'gallon', 'gallons'),
    'serving': ('serving', 'servings'), 'piece': ('piece', 'pieces'),
}
UNIT_ALIASES = {alias: unit for unit, aliases in UNIT_NAMES.items() for alias in aliases}
UNIT_PATTERN = '|'.join(re.escape(alias) for alias in sorted(UNIT_ALIASES, key=len, reverse=True))
QUANTITY_PATTERN = r'(\d+ \d+/\d+|\d+/\d+|\d+(?:\.\d+)?|\.\d+)'


def parse_food_input(text):
    text = ' '.join(str(text).strip().lower().split())
    for symbol, fraction in {'¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8'}.items():
        text = re.sub(r'(\d)' + symbol, r'\1 ' + fraction, text)
        text = text.replace(symbol, fraction)
    if not text or len(text) > 160:
        raise ValueError('Enter a food description of up to 160 characters.')

    match = re.match(r'^' + QUANTITY_PATTERN + r'\s*(.*)$', text)
    if match:
        amount, food = match.groups()
        if '/' in amount:
            whole, _, fraction = amount.rpartition(' ')
            numerator, denominator = map(int, fraction.split('/'))
            if denominator == 0:
                raise ValueError('A portion fraction needs a nonzero denominator.')
            quantity = int(whole or 0) + numerator / denominator
        else:
            quantity = float(amount)
        unit_match = re.match(r'^(' + UNIT_PATTERN + r')\b\.?\s*(.*)$', food)
        if unit_match:
            unit = UNIT_ALIASES[unit_match[1]]
            food = re.sub(r'^of ', '', unit_match[2])
        else:
            unit = 'piece'
        if not food or not food[0].isalpha() or quantity <= 0:
            raise ValueError('Enter a positive quantity followed by a food name.')
    else:
        if re.match(r'^[-+.]?\d', text):
            raise ValueError('Enter a positive quantity and food name.')
        quantity, unit, food = 100, 'g', text
    food=ALIASES.get(food.casefold(),food.casefold())
    return dict(query=food,quantity=quantity,unit=unit)


def portion_reference(name):
    name=name.casefold()
    exact = {'egg, whole':'egg', 'banana':'banana', 'apple':'apple', 'avocado':'avocado', 'milk, whole':'milk', 'olive oil':'olive oil', 'whole wheat bread':'bread', 'white rice, cooked':'cooked white rice'}
    if name in exact:
        return PORTIONS[exact[name]]
    return {}


def to_grams(quantity,unit,food_name,grams_per_unit=None):
    quantity=float(quantity)
    if not math.isfinite(quantity) or quantity<=0: raise ValueError('Quantity must be greater than zero.')
    volume_ml = quantity * VOLUME_TO_ML[unit] if unit in VOLUME_TO_ML else None
    if unit in MASS_TO_GRAMS:
        factor = MASS_TO_GRAMS[unit]
        note = f'1 {unit} = {factor:.8g} g'
    elif unit in VOLUME_TO_ML or unit in ('serving', 'piece'):
        reference = portion_reference(food_name)
        if grams_per_unit is not None:
            factor = float(grams_per_unit)
            note = f'Your conversion: {factor:.6g} g per {unit}'
        else:
            if unit in VOLUME_TO_ML:
                density = reference.get('density')
                factor = density * VOLUME_TO_ML[unit] if density is not None else None
            else:
                factor = reference.get(unit)
            if factor is None:
                volume = f'{volume_ml:.6g} mL. ' if volume_ml is not None else ''
                raise ValueError(f'{volume}Enter grams per {unit} from the label or a scale.')
            note = f'Estimated {factor:.6g} g per {unit} for this food'
        if not math.isfinite(factor) or not 0 < factor <= 10000:
            raise ValueError('Enter a valid grams-per-unit conversion.')
        if volume_ml is not None and unit != 'ml':
            note = f'{quantity:.6g} US {unit} = {volume_ml:.6g} mL · {note}'
    else:
        raise ValueError('Choose a supported measurement unit.')
    grams=quantity*factor
    if round(grams, 4) <= 0: raise ValueError('Portion weight is too small.')
    if grams>10000: raise ValueError('Portion cannot exceed 10,000 g.')
    return dict(grams=round(grams,4),quantity=quantity,unit=unit,grams_per_unit=factor,note=note)


def calculate_nutrition(per100, grams):
    return {k:round(float(per100[k])*grams/100,4) for k in ('calories','protein','carbs','fat')}
