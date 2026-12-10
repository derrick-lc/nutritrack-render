const { chromium } = require('playwright');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900}});
    const openAccountPage = async route => {
      await page.locator('#desktop-account:visible, #mobile-avatar:visible').click();
      await page.locator(`[data-account-page=${route}]`).click();
    };
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(process.env.BASE_URL || 'http://localhost:5350');
    await page.locator('#auth-switch').click();
    await page.locator('#auth-name').fill('Wellness browser QA');
    await page.locator('#auth-email').fill(`qa-${Date.now()}@example.com`);
    await page.locator('#auth-password').fill('browser-fixture-2026');
    await page.locator('#auth-submit').click();
    await page.locator('#onboard-profile').waitFor();
    await page.locator('#onboard-profile a').click();
    const profile = page.locator('#profile-form');
    await page.locator('#unit-preference').selectOption('metric');
    await profile.locator('[name=height_cm]').waitFor();
    for (const [field,value] of Object.entries({age:'40',height_cm:'180',weight:'90',target:'85'}))
      await profile.locator(`[name=${field}]`).fill(value);
    await profile.locator('[name=activity]').selectOption('moderate');
    await profile.locator('[name=sex]').selectOption('male');
    await profile.locator('[name=goal]').selectOption('loss');
    await profile.locator('[name=eligible]').check();
    await profile.locator('[type=submit]').click();
    await page.locator('#delete-profile').waitFor();
    await openAccountPage('plan');
    await page.getByText(/Estimated BMI/).waitFor();
    await page.locator('#preview-plan').click();
    await page.locator('#apply-well-plan').click();
    await page.locator('#plan-history').getByText('Weight Loss').waitFor();
    await page.locator('#generate-meals').click();
    await page.locator('#plan-suggestions button').first().click();
    await page.locator('#save-entry').click();
    await page.getByText(/Saved Foods/).waitFor();
    await page.locator('[data-page=diary]').click();
    assert.equal(await page.locator('.entry-row').count(),0);
    await openAccountPage('plan');
    page.once('dialog', dialog => dialog.accept());
    await page.locator('[data-plan-eat]').click();
    await page.locator('#planned-foods').getByText('Logged',{exact:true}).waitFor();
    await page.locator('[data-page=diary]').click();
    await page.locator('.entry-row').first().waitFor();
    await page.locator('[data-page=analytics]').click();
    await page.locator('#page-analytics [data-trends-page=progress]').click();
    const form = page.locator('#measurement-form');
    const details = form.locator('#measurement-details');
    await page.locator('#weight-label').getByText('Weight (kg)').waitFor();
    assert.equal(await details.evaluate(element=>element.open),false);
    await form.locator('[name=weight]').fill('89');
    await details.locator('summary').click();
    await form.locator('[name=body_fat]').fill('21');
    await form.locator('[name=waist]').fill('93');
    await form.locator('[name=notes]').fill('Morning weigh-in');
    await form.locator('[type=submit]').click();
    await page.locator('#weight-plot svg').waitFor();
    await page.locator('.history-disclosure > summary').click();
    const record = page.locator('.measurement-record').first();
    assert.equal(await record.locator('[data-measure-edit]').isVisible(),false);
    await record.locator('summary').click();
    await record.locator('[data-measure-edit]').click();
    await form.getByRole('heading',{name:'Edit Measurement'}).waitFor();
    assert.equal(await details.evaluate(element=>element.open),true);
    assert.equal(await form.locator('[name=notes]').inputValue(),'Morning weigh-in');
    await form.locator('[name=weight]').fill('88.5');
    await form.locator('[type=submit]').click();
    await page.locator('#weight-summary').getByText('88.5 kg',{exact:true}).first().waitFor();
    assert.equal(await details.evaluate(element=>element.open),false);
    await page.evaluate(async () => {
      for (const [offset,weight] of [[-7,91],[-6,90]]) {
        await api('/measurements','POST',{date:addCalendarDays(today(),offset),weight,units:'metric'});
      }
    });
    await page.locator('[data-page=analytics]').click();
    await page.locator('#chart svg').waitFor();
    assert.equal(await page.locator('#page-analytics #weight-plot, #page-analytics #plan-comparison').count(),0);
    await openAccountPage('plan');
    await page.locator('#plan-comparison summary').click();
    await page.locator('#plan-comparison-data table').waitFor();
    await page.setViewportSize({width:320,height:800});
    for (const route of ['dashboard','plan','progress','analytics','settings']) {
      if (['plan','settings'].includes(route)) {
        await openAccountPage(route);
      } else if (route === 'progress') {
        await page.locator('[data-page=analytics]').click();
        await page.locator('#page-analytics [data-trends-page=progress]').click();
      } else {
        await page.locator(`[data-page=${route}]`).click();
      }
      await page.locator('#page-'+route).waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),route+' has horizontal overflow');
    }
    const phone = await browser.newPage({
      viewport:{width:390,height:844},hasTouch:true,isMobile:true,
      storageState:await page.context().storageState()
    });
    try {
      await phone.goto(new URL('#analytics',page.url()).href);
      const bar = phone.locator('#chart [data-bar-day]').first();
      const date = await bar.getAttribute('data-bar-day');
      const hit = phone.locator(`#chart [data-chart-day="${date}"]`);
      await hit.tap();
      assert.equal(await hit.getAttribute('aria-pressed'),'true');
      assert.equal(await hit.evaluate(element=>getComputedStyle(element).fill),'rgba(0, 0, 0, 0)');
      await phone.locator('#chart .chart-bar.selected').waitFor();
      assert.match(await phone.locator('#chart-reading strong').innerText(),/\d kcal$/);
      await phone.locator('#page-analytics [data-trends-page=progress]').tap();
      await phone.locator('#page-analytics').waitFor({state:'hidden'});
      const weightDates = phone.getByRole('group',{name:'Weight Date Range'});
      const weightPoints = phone.locator('#weight-plot [data-weight-index]');
      await weightPoints.last().waitFor();
      assert.equal(await weightPoints.count(),3);
      await weightDates.getByText('7 Days',{exact:true}).tap();
      assert.equal(await weightPoints.count(),2);
      assert.equal(await phone.locator('#weight-history-count').innerText(),'2 Records');
      await weightDates.getByRole('radio',{name:'7 Days',exact:true}).focus();
      await phone.keyboard.press('ArrowRight');
      assert.equal(await weightPoints.count(),3);
      await phone.locator('#weight-plot [data-weight-index]').last().tap();
      assert.equal(await phone.locator('#weight-reading strong').innerText(),'88.5 kg');
      assert.equal(await phone.locator('#weight-plot .weight-line').evaluate(element=>getComputedStyle(element).stroke),'rgb(50, 120, 184)');
      await phone.locator('#weight-summary progress').waitFor();
      const phoneForm = phone.locator('#measurement-form');
      const detailsToggle = phoneForm.locator('#measurement-details summary');
      const waist = phoneForm.getByRole('spinbutton',{name:'Waist (cm)'});
      assert.equal(await waist.isVisible(),false);
      await detailsToggle.tap();
      await waist.waitFor();
      await detailsToggle.tap();
      await waist.waitFor({state:'hidden'});
      for (const [metric,reading] of [['waist_cm','93 cm'],['body_fat','21%']]) {
        await phone.locator('#weight-metric').selectOption(metric);
        assert.equal(await phone.locator('#weight-reading strong').innerText(),reading);
      }
      await phone.locator('.sidebar a[data-page=dashboard]').tap();
      await phone.locator('.dashboard-more summary').tap();
      const weeklyWeight = phone.locator('#dashboard-weight-plot');
      await weeklyWeight.locator('.weight-line').waitFor();
      assert.equal(await weeklyWeight.locator('[data-weight-index]').count(),2);
      assert.equal(await phone.locator('#dashboard-weight-change').innerText(),'−1.5 kg · 7 Days');
      await weeklyWeight.locator('[data-weight-index]').first().tap();
      assert.equal(await phone.locator('#dashboard-weight-reading strong').innerText(),'90 kg');
      const selectedBar = phone.locator('.week-day[aria-pressed=true] .week-fill');
      assert.equal(await selectedBar.evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(175, 97, 25)');
      await phone.locator('.week-day:has(.week-missing)').first().tap();
      await phone.locator('.week-day[aria-pressed=true]:has(.week-missing)').waitFor();
      assert.equal(await phone.locator('.week-fill').first().evaluate(element=>getComputedStyle(element).backgroundColor),'rgb(219, 139, 38)');
    } finally { await phone.close(); }
    assert.deepEqual(errors,[]);
    console.log('PASS: onboarding, planning, meal confirmation, measurement edits, chart taps and colors on 390px, and five 320px routes.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
