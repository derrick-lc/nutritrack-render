# Verification record

Verified locally on November 26, 2026, with Python 3.13 and Chromium. No GitHub submission or remote deployment was performed.

## Automated backend checks

Command:

```sh
python3 -m unittest discover -s tests -v
```

**13 tests passed.** Coverage includes:

1. Additive migration preserves saved entries and schema version.
2. Missing calendar days are excluded from averages; logged zero-calorie days count.
3. Protected endpoints, password hashing, login/logout, and expired sessions.
4. Account A cannot list, edit, or delete account B's records, including altered IDs.
5. Custom-range boundaries, previous-period averages, percentage change, trailing seven-calendar-day means.
6. Empty 30-day data returns null averages rather than fictitious zero intake.
7. Incomplete USDA nutrient records are excluded rather than zero-filled.
8. Login throttling and quantity/unit integrity; invalid mutations roll back.
9. Offline food lookup, USDA nutrient-ID mapping, upstream API failure handling.
10. Reopening the database preserves entries and isolated user goals.
11. Photo data round-trip and invalid/unsupported upload rejection.
12. Natural-language examples, g/kg conversions, food-specific milk density and egg weights, explicit serving weights, rejection of unknown volume conversions.
13. Negative/nonfinite input, malformed dates, invalid meals, invalid goals, unsupported analytic periods, and cross-origin writes.

The photo unit test checks format signatures, storage, and retrieval. It is not a comprehensive image-decoder or malware test.

## Actual browser checks

The optional `tests/browser_smoke.cjs` uses Playwright. The application itself does not depend on it. To reproduce with a separate development Node environment:

```sh
npm install --no-save playwright
npx playwright install chromium
# In another terminal, start the app first.
node tests/browser_smoke.cjs
```

Use a test database (`NUTRITRACK_DB=/tmp/nutritrack-browser.sqlite3 python3 app.py`) so automated accounts do not enter a real diary. `BASE_URL` can point to a different local port. `CHROMIUM_PATH` can specify an existing compatible Chromium executable. Test screenshots are written to ignored `test-results/`.

The browser workflow verified:

- Registration and entry into the authenticated app.
- Searching `150g chicken breast`, selecting a result, and calculating **247.5 kcal for 150 g** from the 165-kcal-per-100-g reference.
- Saving a meal and observing recalculated dashboard totals.
- Editing the food name and nutrient values.
- Manual entry, real PNG file selection, preview, and saving the photo fallback.
- Seven-day display, 30-day/all-time/custom filters, and changing the nutrient chart to protein.
- Changing calorie targets to 2400 and observing the new dashboard goal.
- Deleting with confirmation and observing the entry count change.
- Desktop at 1440 pixels and mobile at 390 pixels, plus document-width overflow checks on Dashboard, Diary, Analytics, and Settings at 320 pixels.
- Logout, login again, full page reload, and retrieval of the remaining saved meal.
- No JavaScript page errors during the tested workflow.

Screenshots were visually inspected. An overflow caused by mobile navigation labels was discovered and fixed. Daily chart values are also available in an accessible table; SVG tooltips use native titles.

## Real process restart

A separate temporary SQLite database and HTTP server on port 5351 were used to register an account and save a meal. The server process was stopped, started again with the same database, and the user logged in. HTTP retrieval returned the original entry and calorie value. The temporary server/database were then removed.

## Verification limits

- **Live USDA**: Verified on December 6, 2026 with a personal key in Phone Preview. For roasted chicken breast (FDC 171477), changing 100 g to 200 g updated calories from 165 to 330, protein from 31 to 62 g, and displayed fat from 3.6 to 7.1 g. Carbs remained 0 g. Request mapping and failure paths were tested with controlled fixtures. Default reference search was verified in the browser.
- **AI recognition**: Suggestion parsing was verified with a mocked OpenAI response. Live photo recognition has yet to be verified with a user-supplied key.
- **Hosting**: local startup and HTTP restart were tested. No Vocareum or public hosting session was available.
- **Security**: targeted application tests were performed; these do not represent a comprehensive penetration test or production certification.
- **Browser matrix**: Chromium only. Other modern browsers should be tested before a public release.


## Wellness expansion

The backend suite has 20 distinct tests after the wellness expansion. Added tests cover metabolic equations, imperial/metric conversion, eligibility and deadline checks, macro energy balance, account isolation, measurement CRUD and rolling means, plan preview versus application, effective-date lookups, diet filters, and single-confirmation meal logging.

The original Chromium smoke test and `tests/browser_wellness.cjs` passed on a separate local database. The wellness workflow exercised registration onboarding, profile save, plan preview and apply, suggested meal review, plan-to-diary confirmation, measurement creation/editing, historical analytics, and five routes at 320 px. The original browser run also verified the manual photo fallback. These original browser runs used offline search. Physical camera hardware remains unverified.
