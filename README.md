# NutriTrack

A full-stack food diary and nutrition analytics application for SI 535. Record a meal, review portion-based estimates, and explore patterns in saved food records. Account data lives in SQLite, not browser local storage.

## Quick start

Requires **Python 3.10 or newer** and a modern browser. No pip packages, Node.js, build step, or API credentials are required for the default local mode.

Clone or download the project repository. Open a terminal in the folder containing `app.py` and run:

```sh
python3 app.py
```

Open **http://localhost:5350**, choose **Continue as Guest** to try it immediately, or create an account with a name, email, and password of at least eight characters. Choose **Explore Demo** for a separate guest diary with 60 days of fictional meal and weight history. Regular accounts start empty. Sign in again after restarting the app to retrieve saved records. Stop the server with Ctrl+C.

On Windows, use `py app.py` if `python3` is unavailable. If the port is occupied, run `PORT=5351 python3 app.py` on macOS/Linux and open the corresponding port.

### Try the demo

Explore Demo opens on November 29, 2026. The included `demo_history.json` contains 525 food entries and 22 measurements from October 1 through November 29. Keep this file next to `app.py`. For older sample records in Trends, choose **All Time** or a custom range covering those dates.

For the chicken example, open the avatar menu and select **Goals & Settings → Measurement Units → Metric**. In Phone Preview, tap **+ → Manual Entry**. Search for `100g chicken breast` offline or `100g chicken breast meat only roasted` with USDA enabled. Select the cooked breast, change the portion to 200 g, choose Lunch, and save. Select **View in Food Diary** to find the entry.

## Features

- Registration, login, logout, expiring server sessions, password hashing, and per-account authorization.
- Dashboard with date selection, actual daily totals, remaining nutrients, goal progress, meal summaries, macro energy shares, and recent trends.
- Search descriptions such as `150g chicken breast`, `2 eggs`, `200g cooked rice`, `1 banana`, and `250ml whole milk`. Select a matching food, review quantities and estimates, and save explicitly.
- US weight (oz, lb), US customary volume (tsp, tbsp, fl oz, cup, pt, qt, gal), and metric or count units. Try `½ cup cooked rice`, `1 1/2 tbsp olive oil`, or `8 fl oz whole milk`. Volume converts to milliliters, then to grams using a food-specific estimate or a grams-per-unit value from the label or a scale. Mass conversions use standard factors; selected common foods have labeled approximate edible weights/densities. Other volume/count units require a user-confirmed grams-per-unit value. Milliliters are never generically treated as grams.
- Manual nutrient entry when a food is unavailable; values refer to the **whole confirmed portion**.
- Optional meal images, preview, removal, and private account-scoped diary storage. Optional OpenAI food suggestions using your own API key.
- Meal diary organized by breakfast, lunch, dinner, and snacks, with historical/future date selection, editing, deletion confirmation, and duplicate warnings.
- Seven-day, 30-day, 60-day, all-time, and custom-date analytics. Switch the trend chart between calories, protein, carbs, and fat. Inspect daily values/tooltips, daily values connected across consecutive logged days, macro energy, current goal percentages, and equal-length previous-period comparisons.
- Responsive desktop sidebar and compact mobile navigation, accessible forms, loading/error states, and save feedback.

## Data and API configuration

### Default offline reference mode

Without `USDA_API_KEY`, search uses a small, explicitly labeled approximate reference library. This is not a live USDA response. It supports a complete offline demo; manually enter label information for other foods. These reference numbers and common-food serving assumptions are estimates and should be verified for real dietary use.

### USDA FoodData Central

Request a key from [USDA FoodData Central](https://fdc.nal.usda.gov/api-key-signup). Copy `.env.example` to `.env` and add `USDA_API_KEY=your_key_here` using your own key, or set it in the server environment. Restart the server after changing configuration. Never put the key in JavaScript or commit `.env`.

The server searches Foundation and SR Legacy food records using `/fdc/v1/foods/search`, maps nutrient IDs 1008/1003/1005/1004, and scales per-100-gram values to the confirmed portion. Search results lacking any required nutrient are excluded rather than silently treating unknown nutrients as zero. Timeouts and upstream errors appear as actionable messages; manual entry remains available. Record source and external FDC ID are retained. User-edited estimates are labeled as adjusted.

The USDA adapter has automated mapping/error tests using controlled fixtures. Live search was verified on December 6, 2026 with the public test key and then with a personal key in Phone Preview. Search `chicken breast meat only roasted` for FDC 171477. The mobile form displayed 165 kcal and 31 g protein for 100 g, and 330 kcal and 62 g protein for 200 g.

### Configuration variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `PORT` | No | `5350` | Local server port |
| `HOST` | No | `127.0.0.1` | Bind address |
| `NUTRITRACK_DB` | No | `data/nutritrack.sqlite3` next to app.py | Persistent database file |
| `USDA_API_KEY` | No | Unset | Live USDA search; otherwise reference library |

The app loads `.env` and `.env.local` without evaluating shell commands. Variables already set in the process environment take precedence. An OpenAI API key is optional and entered in the meal form when using Identify Food.

## Architecture

```text
Browser: static HTML + CSS + JavaScript
    → same-origin JSON requests
Python WSGI application: authentication, validation, authorization, CRUD
    → nutrition.py: parsing, food normalization, conversion, nutrient scaling
    → USDA HTTPS adapter (optional)
    → SQLite: users, goals, entries, sessions, auth attempt counters
    → date-based aggregation and analytics
```

`app.py` uses Python's built-in WSGI server for local/course development. SQL queries are parameterized. The interface shares account, entry, date, and goal state and refetches authoritative records after mutations. `nutrition.py` separates input processing from UI logic.

### Database

The database is created automatically. Additive schema migrations run at startup (`PRAGMA user_version=5`) and preserve existing records.

- **users**: unique email, display name, salted PBKDF2 password, creation timestamp.
- **entries**: owning user, meal date/category, normalized food name, original quantity/unit, confirmed grams, nutrients, optional image data, provenance/FDC ID, conversion note, creation/update timestamps.
- **goals**: one record per user, calorie/protein/carb/fat goals, update timestamp.
- **sessions**: random opaque token, user relationship, expiry.
- **auth_attempts**: hashed IP/email identity and attempt time for credential throttling.

A `(user_id, date)` index supports diary and aggregate queries. Foreign keys are enabled. Entries are retained until explicitly deleted. Images are stored in SQLite with their entry and are never exposed through public image filenames. Back up the database to retain both meals and photos; do not commit it.

### Processing pipeline

Food description → normalized food/quantity/unit → reference or USDA matching → explicit mass/density conversion → validated portion nutrition → editable user review → authenticated save → date aggregates → visual analytics.

- Missing calendar days are **No Data**, not zero intake.
- A logged zero-calorie day is included as an actual recorded day.
- Averages use the number of **logged days**, shown on screen; a partial log is not assumed to be a complete diet.
- Rolling averages use logged days in the trailing **seven calendar days**, including available dates before the selected range. Lines break across unlogged days.
- Previous-period comparison uses the immediately preceding equal-length date interval. Percentage change is unavailable when the previous average is missing or zero.
- Macro-derived energy is `4 × protein + 4 × carbs + 9 × fat`; this is clearly distinguished from database-reported calories.
- Goal percentages use the targets saved for each logged date. Dates before the first saved version have no known historical target.

## Tests

```sh
python3 -m unittest discover -s tests -v
```

Tests create temporary databases and do not modify your diary. They exercise authentication/session expiry, password storage, server-side account isolation, entry CRUD/history, persistence, additive migrations, goals, parsing and conversions, missing data, zero-calorie days, rolling averages, period comparisons, custom ranges, photo validation, invalid inputs, CSRF origin checks, USDA field mapping, and upstream errors.

See [TESTING.md](TESTING.md) for the performed browser checks and exact verification limits. Browser automation is an optional development tool; it is not needed to run this application.

## Demo account and sample history

Optionally run:

```sh
python3 seed_demo.py
```

This creates a separate `demo@nutritrack.local` account with explicitly labeled sample records and weight measurements from October 1 through November 29, 2026, including gaps on days without a meal log. It prints a generated password once. It does not add samples to your own account or overwrite an existing demo account. Sample records are for presentation, not actual personal intake.

## Security and deployment

Passwords use random salts and PBKDF2-HMAC-SHA256. Opaque session cookies are HttpOnly and SameSite=Lax, expire after seven days, and use Secure when WSGI reports HTTPS. Logout invalidates the token. Login attempts are throttled per IP/email pair. Every entry query/mutation uses the authenticated owner ID. JSON-only mutation requests, cross-origin rejection, safe DOM escaping, CSP, parameterized SQL, finite numeric validation, and image type/signature/size checks reduce common application risks.

The built-in local server is intended for coursework and demos, not a public production service. A public deployment should use a maintained WSGI server, HTTPS, backups, server-wide rate limiting, upload decoding/re-encoding/scanning, and a durable disk. Do not expose this local development server directly to the internet. Password reset/email verification are not included.

For Vocareum or a container preview, set the expected forwarded port and bind address, for example:

```sh
HOST=0.0.0.0 PORT=8000 python3 app.py
```

Open the environment's port preview for 8000. If the environment uses a different port, set that value instead. This configuration is supported, but no Vocareum deployment was performed. Keep `NUTRITRACK_DB` on persistent storage; ephemeral deployments lose their database when replaced.

For an existing WSGI host, use `app:application` as the callable. Initialization/migrations occur on import. The host must communicate HTTPS correctly for Secure cookies. Do not trust arbitrary forwarded headers.

## Course proposal checklist

| Approved requirement / complexity marker | Implementation |
|---|---|
| Multiple pages and shared state | Dashboard, Add Food dialog, Diary, Analytics, Settings |
| Persistent data | SQLite, migrations, retained history, per-user goals |
| External API | Server-side USDA adapter; live access requires a supplied key |
| Non-trivial logic | Parsing, unit conversion, portion scaling, date aggregation, missing-data rules, rolling means, period comparisons |
| Authentication | Registration, login/logout, hashed passwords, sessions, owner-scoped reads and writes |
| Responsive UX | Desktop sidebar and mobile layout; browser overflow checks |
| Food photos | Capture, preview, and save photos. Optional food suggestions use a user-supplied OpenAI key. |
| Personal goals | Persistent custom targets and progress |
| Analytics | 7/30/60/all/custom ranges, all four nutrients, averages, distribution, progress, rolling mean, comparison |

## Profiles, plans and progress

A new account can opt into a health profile from its dashboard. Settings supports US and metric inputs. The app stores centimeters and kilograms, and displays weight and waist in the profile's selected units. Body fat is entered by the user. The app does not infer it from BMI.

My Plan previews an estimate without changing daily targets. Choosing **Apply these targets** saves a new version for that date. Settings can save user-defined targets as separate versions. A later version on the same day becomes the effective one for that day. The planner can use the latest measurement for a preview at the user's request. Measurements never change targets on their own. Dates before the first saved version have no known historical target.

The adult planner estimates resting energy with [Mifflin–St Jeor](https://pubmed.ncbi.nlm.nih.gov/2305711/) and multiplies by the selected activity factor. It uses a project-specific adjustment of up to 300 kcal or 10% for loss, zero for maintenance, and 200–250 kcal for gain. The default energy split uses 20% protein and 30% fat, with the rest from carbohydrate. The muscle-gain setting uses 25% protein. These are product rules, not individualized clinical recommendations. Macro math uses 4/4/9 kcal per gram. The optional timeframe is a static illustration using an approximate 7,700 kcal per kg assumption and a sensitivity range. Actual progress may differ. The planner refuses short deadlines and some weight targets, and requires adult eligibility confirmation. See the [NIDDK Body Weight Planner](https://www.niddk.nih.gov/bwp) for its adult-use limits and the [USDA DRI calculator](https://www.nal.usda.gov/human-nutrition-and-food-safety/dri-calculator) for dietary reference context.

Weight & Progress supports editing and deleting dated weight, optional waist, and optional body fat records. The seven-day rolling average uses only measurements in that seven-calendar-day window. Analytics aligns weight with saved food, planned portions, and dated targets. Weight and intake charts do not establish a causal relationship.

**Meal suggestions** rank portions from the existing offline reference catalog by remaining nutrition and meal category. **Suggest a day** offers example foods across the four meal categories. These are editable starting points, not a full-day nutrition prescription. Vegetarian and vegan filters are supported. Free-text allergies or restrictions pause automated suggestions. Always check ingredients and cross-contact. Planned foods are saved apart from consumed foods and only enter the diary on confirmation. Nutrients in these suggestions come from the labeled local reference catalog, while the existing food-search screen still supports optional live USDA lookup.

### Guest sessions

Choose **Continue as guest** to log meals without an email or password. A guest has a private diary and goals tied to the browser's session cookie. Guest access is available for up to seven days. Signing out or clearing the cookie ends access to that guest diary. Guest records are kept separately from registered accounts.

### Schema version 5

Versions 4 and 5 add guest-account, profile-photo and measurement-preference fields to the existing users table. In Settings, choose US customary or Metric for food portions, weight and waist. Macros retain standard nutrition-label grams.

| Table | Data |
|---|---|
| `health_profiles` | Owner, validated profile with metric measurements, optional fields and preferences, creation and update timestamps |
| `body_measurements` | Owner, measurement date, weight kg, optional body fat, waist cm, and notes |
| `nutrition_plans` | Owner, effective start and exclusive end date, target values, goal, BMR/TDEE for generated plans, method, creation timestamp |
| `planned_meals` | Owner, date, meal category, validated food and nutrition, consumption confirmation time |

All four tables are added at startup. Existing food records, goals, and accounts are retained. The existing app remains dependency-free.

### Photo workflow

Choose **Take Photo** in Add Food and allow camera access. The live preview works on localhost or HTTPS in supported browsers and prefers the rear camera on phones. Select **Capture Photo**, then **Retake** or **Use Photo**. If the browser cannot open the live preview, use the system camera or file picker. Once the photo is attached, look up the food or enter its nutrition and save the meal to the Food Diary. Photos are stored with the meal. To get suggestions, expand **Identify Food**, enter your own OpenAI API key, and select **Identify**. This sends the photo to OpenAI using your API quota. The app does not save your key. Select a suggestion to search the configured food catalog, choose a matching search result, confirm the portion, and save.

### Suggested demo

Register and complete the optional profile. Preview and apply a plan, then add two measurements and compare their trend. Log a meal from an existing photo or search. Add a suggested food to the planner, show the diary totals, mark the planned food eaten, and return to the dashboard to show the update. Finish in Analytics by showing the date range, planned versus logged calories, and dated targets.

## Limitations and next steps

Live USDA search requires a configured key. Common serving/density conversions are approximate and intentionally limited to known food names. The app does not infer that a diary day is complete, provide medical recommendations, or support barcode scanning, favorites, or account recovery. Potential next improvements include measured serving metadata from food APIs, CSV export, and production hosting.
