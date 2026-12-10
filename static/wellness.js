'use strict';

const wellnessState = { profile: null, metrics: null, weights: [], preview: null, measurementId: null };
const profileForm = $('#profile-form');
const measurementForm = $('#measurement-form');
const measurementDetails = $('#measurement-details');
const kgPerLb = .45359237;
const isUS = () => state.user?.units !== 'metric';
const weightValue = kg => isUS() ? kg / kgPerLb : kg;
const weightText = kg => kg == null ? '—' : fmt(weightValue(kg)) + (isUS() ? ' lb' : ' kg');
const waistValue = cm => cm == null ? '' : cm / (isUS() ? 2.54 : 1);
const nutrientsText = row => `${fmtKcal(row.calories)} kcal · ${fmt(row.protein)} g protein · ${fmt(row.carbs)} g carbs · ${fmt(row.fat)} g fat`;
const formObject = form => Object.fromEntries(new FormData(form));
const goalLabels = {loss:'Weight Loss',maintenance:'Weight Maintenance',gain:'Weight Gain',muscle:'Muscle Gain',manual:'Custom Targets'};

function profileUnitFields() {
  const us = profileForm.elements.units.value === 'us';
  for (const label of profileForm.querySelectorAll('[data-us],[data-metric]')) {
    const visible = label.hasAttribute('data-us') === us;
    label.hidden = !visible;
    label.querySelector('input').required = visible;
  }
  $('#profile-weight-label').textContent = `Current Weight (${us ? 'lb' : 'kg'})`;
  $('#profile-target-label').textContent = `Target Weight (${us ? 'lb' : 'kg'})`;
  $('#profile-waist-label').textContent = `Waist (${us ? 'in' : 'cm'}, Optional)`;
}

function convertProfileUnits(units) {
  const us = units === 'us';
  profileForm.elements.units.value = units;
  const fields = profileForm.elements;
  for (const [name, factor] of [['weight', kgPerLb], ['target', kgPerLb], ['waist', 2.54]]) {
    if (fields[name].value !== '') fields[name].value = +(Number(fields[name].value) * (us ? 1/factor : factor)).toFixed(4);
  }
  if (us && fields.height_cm.value) {
    const inches = Number(fields.height_cm.value) / 2.54;
    fields.feet.value = Math.floor(inches / 12);
    fields.inches.value = +(inches % 12).toFixed(4);
  } else if (!us && fields.feet.value) {
    fields.height_cm.value = +((12 * Number(fields.feet.value) + Number(fields.inches.value)) * 2.54).toFixed(4);
  }
  profileUnitFields();
}

function renderProfile() {
  profileForm.reset();
  const p = wellnessState.profile;
  if (p) {
    const inches = p.height_cm / 2.54;
    const inputs = {...p, units:isUS()?'us':'metric', feet: Math.floor((inches + 1e-8) / 12), inches: +(inches % 12).toFixed(4) % 12,
      weight: +weightValue(p.weight_kg).toFixed(4), target: +weightValue(p.target_kg).toFixed(4), waist: p.waist_cm == null ? '' : +waistValue(p.waist_cm).toFixed(4)};
    for (const input of profileForm.elements) {
      if (input.name && input.name in inputs && input.type !== 'checkbox') input.value = inputs[input.name] ?? '';
    }
    profileForm.elements.eligible.checked = p.eligible;
  }
  profileForm.elements.units.value = isUS() ? 'us' : 'metric';
  $('#unit-preference').value = profileForm.elements.units.value;
  $('#delete-profile').hidden = !p;
  syncDateControls();
  profileUnitFields();
}

async function refreshWellness(page) {
  if (page === 'settings') {profileForm.hidden = true;$('#unit-preference').disabled = true;}
  try {
    const [profile, weights] = await Promise.all([api('/profile'), api('/measurements')]);
    Object.assign(wellnessState, profile, {weights});
    if (page === 'settings') renderProfile();
  } finally {
    if (page === 'settings') {profileForm.hidden = false;$('#unit-preference').disabled = false;}
  }
  const weights = wellnessState.weights;
  if (page === 'dashboard') renderDashboardWeight(weights);
  if (page === 'progress') {
    resetMeasurement();
    renderWeight();
  }
  if (page === 'plan') {
    wellnessState.preview = null;
    $('#plan-preview').replaceChildren();
    $('#plan-error').textContent = '';
    $('#plan-metrics').textContent = !wellnessState.profile ? 'Save a health profile to preview a plan.' : wellnessState.metrics.bmi == null ?
      'Metabolic estimates are available for adults.' :
      `Estimated BMI ${wellnessState.metrics.bmi} · BMR ${fmtKcal(wellnessState.metrics.bmr)} kcal/day · Maintenance ${fmtKcal(wellnessState.metrics.tdee)} kcal/day · ${weightText(Math.abs(wellnessState.metrics.difference_kg))} to target. These are estimates.`;
    $('#planned-date').value ||= today();
    syncDateControls();
    $('#plan-suggestions').replaceChildren();
    await Promise.all([renderPlanHistory(), renderPlanned()]);
  }
}

profileForm.onsubmit = guard(async event => {
  event.preventDefault();
  const body = formObject(profileForm);
  body.eligible = profileForm.elements.eligible.checked;
  Object.assign(wellnessState, await api('/profile', 'PUT', body));
  renderProfile();
  $('#onboard-profile').hidden = true;
  toast('Health profile saved.');
});
$('#delete-profile').onclick = guard(async () => {
  if (!confirm('Delete your health profile? Measurements and past targets can be managed separately.')) return;
  await api('/profile', 'DELETE', {});
  Object.assign(wellnessState, {profile:null, metrics:null});
  renderProfile();
  toast('Health profile deleted.');
});

async function renderPlanHistory() {
  const {history} = await api('/plan');
  $('#plan-history').innerHTML = history.length ? history.map(row =>
    `<div class="well-row"><div><strong>${esc(goalLabels[row.goal] || row.goal)}</strong><small>${esc(row.start_date)}${row.end_date ? ' to ' + esc(row.end_date) + ' (Exclusive)' : ' · Current'}</small></div><span>${nutrientsText(row)}</span></div>`).join('') : '<p class="muted">Applied and custom targets will appear here.</p>';
}

$('#preview-plan').onclick = async () => {
  const button = $('#preview-plan');
  button.disabled = true;
  const useLatest = $('#use-latest').checked;
  $('#plan-error').textContent = '';
  $('#plan-preview').replaceChildren();
  try {
    const plan = await api('/plan','POST',{use_latest:useLatest});
    wellnessState.preview = plan;
    $('#plan-preview').innerHTML = `<div class="well-callout"><h3>Suggested Targets</h3>
      <p><strong>${nutrientsText(plan)}</strong></p>
      <p>${fmtKcal(plan.maintenance)} kcal Estimated Maintenance · ${plan.adjustment >= 0 ? '+' : '−'}${fmtKcal(Math.abs(plan.adjustment))} kcal Adjustment</p>
      ${plan.weeks ? `<p>Illustrative Rate: ${weightText(plan.weekly_kg[0])} to ${weightText(plan.weekly_kg[1])} per week. Estimated Timeframe: ${plan.weeks.join('–')} weeks. Actual changes vary.</p>` : ''}
      <p class="muted">${esc(plan.method)} These estimates are general information.</p><button id="apply-well-plan" class="primary">Apply These Targets</button></div>`;
    $('#apply-well-plan').onclick = guard(async () => {
      const button = $('#apply-well-plan');
      button.disabled = true;
      try {
        await api('/plan','POST',{...plan,use_latest:useLatest,apply:true});
        state.goals = await api('/goals');
        renderGoals();
        $('#plan-preview').replaceChildren();
        await renderPlanHistory();
        toast('Targets applied from today.');
      } finally { button.disabled = false; }
    });
  } catch (error) { $('#plan-error').textContent = error.message; }
  finally { button.disabled = false; }
};

function resetMeasurement() {
  wellnessState.measurementId = null;
  measurementForm.reset();
  measurementForm.elements.date.value = today();
  measurementForm.elements.date.max = today();
  $('#weight-label span').textContent = isUS() ? 'Weight (lb)' : 'Weight (kg)';
  $('#waist-label span').textContent = isUS() ? 'Waist (in)' : 'Waist (cm)';
  $('#measurement-heading').textContent = 'Record a Measurement';
  $('#save-measurement').textContent = 'Save Measurement';
  measurementDetails.open = false;
  $('#cancel-measurement').hidden = true;
  syncDateControls();
}
$('#unit-preference').onchange = guard(async event => {
  const select = event.target;
  const previous = isUS() ? 'us' : 'metric';
  select.disabled = true;
  try {
    const result = await api('/measurement-units','PUT',{units:select.value});
    state.user.units = result.units;
    if (result.units !== previous) convertProfileUnits(result.units);
    renderDiary();
    toast('Measurement units updated.');
  } catch (error) {
    select.value = previous;
    throw error;
  } finally {
    select.disabled = false;
  }
});

const measurementName = {weight_kg:'Weight',waist_cm:'Waist',body_fat:'Body Fat'};
const dateShort = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const measurementDate = date => dateShort.format(new Date(date+'T00:00:00Z'));
const weightChangeText = kg => Math.round(weightValue(Math.abs(kg)) * 10) === 0
  ? 'No Change'
  : (kg > 0 ? '+' : '−') + weightText(Math.abs(kg));

function measurementText(value, metric) {
  if (metric==='weight_kg') return weightText(value);
  if (metric==='waist_cm') return fmt(waistValue(value))+(isUS()?' in':' cm');
  return fmt(value)+'%';
}

function weightChart(rows, metric, range) {
  const average = metric==='weight_kg' && !range;
  const values = rows.flatMap(row => average && row.rolling_kg != null ? [row[metric],row.rolling_kg] : [row[metric]]);
  const min = Math.min(...values), max = Math.max(...values);
  const margin = Math.max((max-min)*.15,.15);
  const low = min-margin, high = max+margin;
  const left=51,right=354,top=18,bottom=range?100:144;
  const [firstDate,lastDate] = range ?? [rows[0].date,rows.at(-1).date];
  const start = Date.parse(firstDate), end = Date.parse(lastDate);
  const x = row => start===end ? (left+right)/2 : left+(Date.parse(row.date)-start)/(end-start)*(right-left);
  const y = value => bottom-(value-low)/(high-low)*(bottom-top);
  const points = (series,key) => series.map(row=>`${x(row)},${y(row[key])}`).join(' ');
  const axes = [.15,.5,.85].map(frac=>{
    const value=low+(high-low)*frac;
    return `<line x1="${left}" x2="${right}" y1="${y(value)}" y2="${y(value)}" class="weight-grid"/><text x="${left-6}" y="${y(value)+3}" text-anchor="end">${measurementText(value,metric)}</text>`;
  }).join('');
  const line = rows.length > 1 ? `<polygon points="${x(rows[0])},${bottom} ${points(rows,metric)} ${x(rows.at(-1))},${bottom}" class="weight-area"/>
      <polyline points="${points(rows,metric)}" class="weight-line"/>` : '';
  const rolling = rows.filter(row=>row.rolling_kg != null);
  const dots = rows.map((row,index)=>{
    const a=index===0?left-6:(x(row)+x(rows[index-1]))/2;
    const b=index===rows.length-1?right+6:(x(row)+x(rows[index+1]))/2;
    const label=`${measurementDate(row.date)}: ${measurementText(row[metric],metric)}`;
    return `<circle class="weight-point" cx="${x(row)}" cy="${y(row[metric])}" r="3" data-weight-point="${index}" aria-hidden="true"/>
            <rect class="chart-hit" x="${a}" y="${top}" width="${b-a}" height="${bottom-top}" data-weight-index="${index}" data-weight-date="${row.date}" role="button" tabindex="-1" aria-label="${label}"/>`;
  }).join('');
  return `<svg class="weight-plot" data-metric="${metric}" viewBox="0 0 368 ${bottom+22}" role="group" aria-label="${measurementName[metric]} over time">
    <g aria-hidden="true">${axes}${line}${average&&rolling.length>1?`<polyline points="${points(rolling,'rolling_kg')}" class="weight-average"/>`:''}
    <text x="${left}" y="${bottom+17}">${measurementDate(firstDate)}</text>${start!==end?`<text x="${right}" y="${bottom+17}" text-anchor="end">${measurementDate(lastDate)}</text>`:''}</g>${dots}
  </svg>${average&&rolling.length>1?'<p class="footnote">Dashed Line: 7-Day Average</p>':''}`;
}

function renderWeightChart(plot, reading, rows, metric, range) {
  const previousDate = plot.querySelector('[aria-pressed=true]')?.dataset.weightDate;
  reading.hidden = !rows.length;
  plot.innerHTML = rows.length ? weightChart(rows,metric,range) :
    `<p class="muted weight-chart-empty">${range ? 'No Weigh-Ins in the Last 7 Days' : 'No Measurements in This Range'}</p>`;
  const hits = [...plot.querySelectorAll('[data-weight-index]')];
  const dots = [...plot.querySelectorAll('[data-weight-point]')];
  function selectPoint(index, focus=false) {
    const row = rows[index];
    if (!row) return;
    const prefix = range && index === rows.length-1 ? 'Latest Weigh-In · ' : '';
    reading.innerHTML = `<span>${prefix}${measurementDate(row.date)}</span><strong>${measurementText(row[metric],metric)}</strong>`;
    hits.forEach((hit, position) => {
      const active = position === index;
      hit.setAttribute('tabindex',active?'0':'-1');
      hit.setAttribute('aria-pressed',String(active));
      dots[position].classList.toggle('selected',active);
      dots[position].setAttribute('r',active?'5':'3');
    });
    if (focus) hits[index].focus();
  }
  plot.onclick = event => {
    const hit = event.target.closest('[data-weight-index]');
    if (hit) selectPoint(Number(hit.dataset.weightIndex));
  };
  plot.onkeydown = event => {
    const hit = event.target.closest('[data-weight-index]');
    if (!hit) return;
    const delta = {ArrowLeft:-1,ArrowRight:1,Enter:0,' ':0}[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    selectPoint(Number(hit.dataset.weightIndex)+delta,true);
  };
  const selectedIndex = rows.findIndex(row=>row.date===previousDate);
  selectPoint(selectedIndex<0?rows.length-1:selectedIndex);
}

function renderDashboardWeight(rows) {
  const end = state.date, start = addCalendarDays(end,-6);
  const week = rows.filter(row=>row.date>=start && row.date<=end);
  const last = rows.filter(row=>row.date<=end).at(-1), profile = end === today() ? wellnessState.profile : null;
  const latestWeight = last?.weight_kg ?? profile?.weight_kg;
  const change = week.length>1 ? weightChangeText(week.at(-1).weight_kg-week[0].weight_kg) : '';
  const latest = $('#dashboard-weight');
  latest.hidden = !!week.length || latestWeight == null;
  latest.innerHTML = latest.hidden ? '' : `<span>${last ? 'Latest Weigh-In · '+measurementDate(last.date) : 'Profile Weight'}</span><strong>${weightText(latestWeight)}</strong>`;
  const delta = $('#dashboard-weight-change');
  delta.hidden = !change;
  delta.textContent = change ? `${change} · 7 Days` : '';
  renderWeightChart($('#dashboard-weight-plot'),$('#dashboard-weight-reading'),week,'weight_kg',[start,end]);
}

function renderWeightSummary(rows) {
  const first = rows[0], last = rows.at(-1), target = wellnessState.profile?.target_kg;
  if (!last) {
    $('#weight-summary').innerHTML='<section class="panel"><h2>No Measurements Yet</h2><p class="muted">Record a weight to start your trend.</p></section>';
    return;
  }
  const change = last.weight_kg-first.weight_kg;
  const changeText = weightChangeText(change);
  const goalDistance = target == null ? 0 : target-first.weight_kg;
  const progress = Math.abs(goalDistance) >= .1 ? Math.max(0,Math.min(100,change/goalDistance*100)) : null;
  const goal = target == null ? '<a href="#settings" class="text-link">Set a Target Weight ↗</a>' :
    `<div class="weight-goal"><div><span>Target ${weightText(target)}</span><span>${weightText(Math.abs(target-last.weight_kg))} to Target</span></div>
    ${progress == null?'':`<progress aria-label="Weight Goal Progress" max="100" value="${progress}">${fmt(progress)}%</progress>`}</div>`;
  $('#weight-summary').innerHTML=`<section class="panel weight-hero">
    <div class="weight-headline"><div><span>Latest Weight</span><strong>${weightText(last.weight_kg)}</strong></div>
    ${rows.length>1?`<span class="weight-change">${changeText}</span>`:''}</div>
    <p class="weight-baseline">Started at ${weightText(first.weight_kg)} · ${measurementDate(first.date)}</p>
    ${goal}
  </section>`;
}

function renderMeasurementHistory(rows) {
  const history = $('#weight-history');
  const expandedId = history.querySelector('.measurement-record[open]')?.dataset.measurementId;
  $('#weight-history-count').textContent = `${rows.length} ${rows.length === 1 ? 'Record' : 'Records'}`;
  history.innerHTML = rows.length ? rows.slice().reverse().map(row=>{
    const date = englishDate.format(new Date(row.date+'T00:00:00Z'));
    return `<details class="measurement-record" name="measurement-history-record" data-measurement-id="${row.id}" ${expandedId===String(row.id)?'open':''}>
      <summary><time datetime="${esc(row.date)}">${date}</time><strong>${weightText(row.weight_kg)}</strong></summary>
      <div class="measurement-record-detail">
        ${row.body_fat != null || row.waist_cm != null ? `<dl class="measurement-record-metrics">
          ${row.body_fat == null ? '' : `<div><dt>Body Fat</dt><dd>${measurementText(row.body_fat,'body_fat')}</dd></div>`}
          ${row.waist_cm == null ? '' : `<div><dt>Waist</dt><dd>${measurementText(row.waist_cm,'waist_cm')}</dd></div>`}
        </dl>` : ''}
        ${row.notes ? `<p class="measurement-record-notes">${esc(row.notes)}</p>` : ''}
        <div class="measurement-record-actions">
          <button type="button" class="secondary" data-measure-edit="${row.id}" aria-label="Edit measurement for ${date}">Edit</button>
          <button type="button" class="text-button" data-measure-delete="${row.id}" aria-label="Delete measurement for ${date}">Delete</button>
        </div>
      </div>
    </details>`;
  }).join('') : '<p class="muted">No Records in This Range</p>';
}

function renderWeight() {
  const rows = wellnessState.weights;
  renderWeightSummary(rows);
  const period = $('#weight-range input:checked').value;
  const start = Date.parse(today()) - (Number(period)-1)*86400000;
  const shown = period === 'all' ? rows : rows.filter(row=>Date.parse(row.date)>=start);
  const metric = $('#weight-metric').value;
  const points = shown.filter(row=>row[metric]!=null);
  renderWeightChart($('#weight-plot'),$('#weight-reading'),points,metric);
  renderMeasurementHistory(shown);
}

$('#weight-range').onchange = $('#weight-metric').onchange = () => {
  $('#weight-plot').replaceChildren();
  renderWeight();
};
$('#cancel-measurement').onclick = resetMeasurement;
measurementForm.addEventListener('invalid', event => {
  if (measurementDetails.contains(event.target)) measurementDetails.open = true;
}, true);
measurementForm.onsubmit = guard(async event => {
  event.preventDefault();
  const id = wellnessState.measurementId;
  await api('/measurements'+(id?'/'+id:''),id?'PUT':'POST',{...formObject(measurementForm),units:isUS()?'us':'metric'});
  wellnessState.weights = await api('/measurements');
  resetMeasurement();
  renderWeight();
  toast('Measurement saved.');
});
$('#weight-history').onclick = guard(async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const id = button.dataset.measureEdit || button.dataset.measureDelete;
  const row = wellnessState.weights.find(item=>item.id === Number(id));
  if (!row) return;
  if (button.dataset.measureDelete) {
    if (!confirm('Delete this measurement?')) return;
    await api('/measurements/'+id,'DELETE',{});
    wellnessState.weights = await api('/measurements');
    resetMeasurement();
    renderWeight();
    return;
  }
  wellnessState.measurementId = row.id;
  const fields = measurementForm.elements;
  for (const [key,value] of Object.entries({...row,weight:weightValue(row.weight_kg),waist:waistValue(row.waist_cm)})) {
    if (fields[key]) fields[key].value = value ?? '';
  }
  $('#measurement-heading').textContent = 'Edit Measurement';
  $('#save-measurement').textContent = 'Save Changes';
  measurementDetails.open = row.body_fat != null || row.waist_cm != null || Boolean(row.notes);
  $('#cancel-measurement').hidden = false;
  syncDateControls();
  fields.weight.focus();
});

let plannedItems = [];
let planningMode = false;
let plannedEditId = null;
let suggestedItems = [];
let suggestionGeneration = 0;

function reviewSuggested(item, day, planning = false) {
  openEntry(null, item.meal);
  planningMode = planning;
  $('#entry-title').textContent = planning ? 'Review Planned Food' : 'Review Suggested Food';
  $('#entry-date').value = day;
  syncDateControls();
  $('#entry-name').value = item.name;
  setEntryPortion(item.grams);
  source = item.source;
  selectedFood = nutritionPer100(item,item.grams);
  for (const key of keys) $('#entry-'+key).value = item[key];
  updateEntryTotal();
}

function suggestionRows(items, scope) {
  return items.map((row,index)=>`<div class="well-row"><div><strong>${esc(foodDisplayName(row.name))}</strong><small>${esc(row.meal)} · ${portionText(row.grams)} · ${nutrientsText(row)}</small><small>${esc(row.reason || row.source)}</small></div><button class="secondary" data-suggest="${index}" data-scope="${scope}">Review</button></div>`).join('');
}

function mealSuggestionList(items) {
  return `<ul class="suggestion-list" aria-label="Suggested Foods" role="list">${items.map((row,index)=>{
    const name = esc(foodDisplayName(row.name));
    return `<li class="suggestion-item">
      <div class="suggestion-item-heading">
        <div><h3>${name}</h3><p class="suggestion-calories">${fmtKcal(row.calories)} <small>kcal</small></p></div>
        <button type="button" class="secondary suggestion-review" aria-label="Review ${name}" data-suggest="${index}">Review</button>
      </div>
      <details class="suggestion-details">
        <summary aria-label="Details for ${name}">Details</summary>
        <div class="suggestion-details-content">
          <p>Suggested Portion <strong>${portionText(row.grams)}</strong></p>
          ${nutritionChips(row)}
          <p>${esc(row.reason || row.source)}</p>
        </div>
      </details>
    </li>`;
  }).join('')}</ul>`;
}

$('#suggestion-meal').onchange = () => {
  suggestionGeneration++;
  $('#meal-suggestions').replaceChildren();
};
$('#load-suggestions').onclick = guard(async () => {
  const serial = ++suggestionGeneration;
  const day = state.date;
  const meal = $('#suggestion-meal input:checked').value;
  const result = await api('/suggestions?date='+day+'&meal='+meal);
  if (serial !== suggestionGeneration || day !== state.date) return;
  suggestedItems = result.items;
  $('#meal-suggestions').innerHTML = result.items.length
    ? mealSuggestionList(result.items) + '<p class="footnote">Portions and nutrition are estimates.</p>'
    : `<p class="muted">${esc(result.message)}</p>`;
});
$('#meal-suggestions').onclick = event => {
  const button = event.target.closest('[data-suggest]');
  if (button) reviewSuggested(suggestedItems[Number(button.dataset.suggest)],state.date);
};

let dailyIdeas = [];
$('#generate-meals').onclick = guard(async () => {
  const date = $('#planned-date').value;
  const data = await api('/suggestions?day=1&date='+date);
  if ($('#planned-date').value !== date) return;
  dailyIdeas = data.items;
  $('#planner-status').textContent = data.message;
  $('#plan-suggestions').innerHTML = suggestionRows(data.items,'plan');
});
$('#planned-date').onchange = guard(async () => {
  $('#plan-suggestions').replaceChildren();
  $('#planner-status').textContent = '';
  await renderPlanned();
});
$('#plan-suggestions').onclick = event => {
  const button = event.target.closest('[data-suggest]');
  if (button) reviewSuggested(dailyIdeas[Number(button.dataset.suggest)],$('#planned-date').value,true);
};
$('#add-planned').onclick = () => {
  openEntry();
  planningMode = true;
  $('#entry-date').value = $('#planned-date').value;
  syncDateControls();
  $('#entry-title').textContent = 'Plan a Food';
};

async function renderPlanned() {
  const date = $('#planned-date').value;
  if (!date) return;
  const items = await api('/planned?date='+date);
  if ($('#planned-date').value !== date) return;
  plannedItems = items;
  const sum = totals(items);
  $('#planned-foods').innerHTML = items.length ? `<h3>Saved Foods · ${nutrientsText(sum)}</h3>`+items.map(row=>
    `<div class="well-row"><div><strong>${esc(foodDisplayName(row.name))}</strong><small>${esc(row.meal)} · ${portionText(row.grams)} · ${nutrientsText(row)}</small></div>
    ${row.consumed_at ? '<small>Logged</small>' : `<button class="text-button" data-plan-edit="${row.id}">Edit</button><button class="secondary" data-plan-eat="${row.id}">Mark Eaten</button>`}
    <button class="text-button" data-plan-delete="${row.id}">Remove</button></div>`).join('') : '<p class="muted">No Planned Foods on This Date</p>';
}

$('#planned-foods').onclick = guard(async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const {planEat,planEdit,planDelete} = button.dataset;
  if (planEdit) {
    reviewSuggested(plannedItems.find(item=>item.id === Number(planEdit)),$('#planned-date').value,true);
    plannedEditId = planEdit;
    $('#entry-date').disabled = true;
    $('#entry-meal').disabled = true;
    syncDateControls();
    return;
  }
  if (planEat && confirm('Add this food and portion to your diary as eaten?')) {
    await api('/planned/'+planEat,'POST',{});
    await Promise.all([renderPlanned(),loadEntries(),loadRecent()]);
    if ($('#plan-comparison').open) await renderPlanComparison();
  }
  if (planDelete && confirm('Remove this food from the meal plan?')) {
    await api('/planned/'+planDelete,'DELETE',{});
    await renderPlanned();
  }
});

async function submitPlanned(entry) {
  if (!planningMode) return false;
  await api('/planned'+(plannedEditId?'/'+plannedEditId:''),plannedEditId?'PUT':'POST',entry);
  closeDialog();
  $('#planned-date').value = entry.date;
  syncDateControls();
  await renderPlanned();
  toast('Planned food saved.');
  return true;
}

async function renderPlanComparison() {
  const data = await api('/analytics?period=30&today='+today());
  const actual = new Map(data.days.map(row=>[row.date,row]));
  const days = Array.from(new Set([...actual.keys(),...Object.keys(data.planned)])).sort();
  const history = data.target_history.filter(row=>row.start_date>=data.start);
  $('#plan-comparison-data').innerHTML =
    '<p class="footnote">Last 30 Days</p>' +
    (days.length ? '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Logged kcal</th><th>Planned kcal</th><th>Target kcal</th></tr></thead><tbody>'+
      days.map(day=>{const target=[...data.target_history].reverse().find(item=>item.start_date<=day);return `<tr><td>${esc(day)}</td><td>${actual.has(day)?fmtKcal(actual.get(day).calories):'—'}</td><td>${data.planned[day]?fmtKcal(data.planned[day].calories):'—'}</td><td>${target?fmtKcal(target.calories):'—'}</td></tr>`;}).join('')+'</tbody></table></div>' :
      '<p class="muted">No Planned or Logged Foods in This Range</p>') +
    (history.length ? '<h3>Target Changes</h3>'+history.map(row=>`<p class="footnote">${esc(row.start_date)} · ${nutrientsText(row)}</p>`).join('') : '');
}

$('#plan-comparison').ontoggle = guard(async event => {
  if (event.target.open) await renderPlanComparison();
});

profileUnitFields();

$('#dismiss-onboard').onclick = () => { $('#onboard-profile').hidden = true; };

// English calendar popup. Native inputs still own ISO values, validation and form submission.
const englishDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const diaryDate = new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const englishMonth = new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
const dateControls = new Map();
const datePanel = document.createElement('div');
datePanel.className = 'calendar-popover';
datePanel.setAttribute('popover','auto');
datePanel.setAttribute('role','dialog');
datePanel.setAttribute('aria-label','Choose a Date');
let activeDate = null;
let shownMonth = null;
const utcDate = (year, month, day) => new Date(Date.UTC(year, month, day));
const dateKey = date => date.toISOString().slice(0,10);

function syncDateControls() {
  for (const [input, control] of dateControls) {
    const isDiary = input.id==='diary-date';
    const format = isDiary ? diaryDate : englishDate;
    control.textContent = input.value ? format.format(new Date(input.value+'T00:00:00Z')) : 'Choose Date';
    if (isDiary) control.setAttribute('aria-label',`Choose Diary Date, ${control.textContent}`);
    control.disabled = input.disabled;
  }
}

function positionCalendar() {
  if (!activeDate || !datePanel.matches(':popover-open')) return;
  const bounds = dateControls.get(activeDate).getBoundingClientRect();
  const width = datePanel.offsetWidth, height = datePanel.offsetHeight;
  datePanel.style.left = Math.max(8, Math.min(bounds.left, innerWidth-width-8))+'px';
  datePanel.style.top = Math.max(8, bounds.bottom+height+8 <= innerHeight ? bounds.bottom+6 : bounds.top-height-6)+'px';
}

function renderCalendar() {
  const year = shownMonth.getUTCFullYear(), month = shownMonth.getUTCMonth();
  const first = utcDate(year,month,1), last = utcDate(year,month+1,0);
  const outside = key => Boolean((activeDate.min && key < activeDate.min) || (activeDate.max && key > activeDate.max));
  const days = Array.from({length:last.getUTCDate()}, (_,i) => {
    const point = utcDate(year,month,i+1), key = dateKey(point);
    return `<button type="button" data-day="${key}" aria-label="${englishDate.format(point)}" aria-pressed="${key===activeDate.value}" ${outside(key)?'disabled':''}>${i+1}</button>`;
  }).join('');
  datePanel.innerHTML = `<div class="calendar-header"><button type="button" data-month="-1" aria-label="Previous Month">‹</button><strong aria-live="polite">${englishMonth.format(first)}</strong><button type="button" data-month="1" aria-label="Next Month">›</button></div>
    <div class="calendar-grid">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>`<small>${day}</small>`).join('')}${'<span></span>'.repeat(first.getUTCDay())}${days}</div>
    <div class="calendar-footer"><button type="button" data-day="" ${activeDate.required?'hidden':''}>Clear</button><button type="button" data-day="${today()}" ${outside(today())?'disabled':''}>Today</button></div>`;
  positionCalendar();
}

for (const input of document.querySelectorAll('input[type="date"]')) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'date-trigger';
  control.setAttribute('aria-haspopup','dialog');
  control.setAttribute('aria-expanded','false');
  const label = input.getAttribute('aria-label') || input.labels[0]?.textContent.trim();
  if (label) control.setAttribute('aria-label', label);
  input.classList.add('date-original');
  input.tabIndex = -1;
  input.setAttribute('aria-hidden','true');
  input.after(control);
  dateControls.set(input,control);
  input.addEventListener('invalid',()=>control.focus());
  control.onclick = () => {
    if (activeDate === input && datePanel.matches(':popover-open')) {
      datePanel.hidePopover();
      return;
    }
    if (datePanel.matches(':popover-open')) datePanel.hidePopover();
    (control.closest('dialog') || document.body).append(datePanel);
    activeDate = input;
    const selected = new Date((input.value || today())+'T00:00:00Z');
    shownMonth = utcDate(selected.getUTCFullYear(),selected.getUTCMonth(),1);
    renderCalendar();
    datePanel.showPopover();
    control.setAttribute('aria-expanded','true');
    positionCalendar();
    (datePanel.querySelector('[aria-pressed="true"]:not(:disabled)') || datePanel.querySelector('button')).focus();
  };
}
datePanel.addEventListener('beforetoggle',event=>{
  if(event.newState==='closed') dateControls.get(activeDate)?.setAttribute('aria-expanded','false');
});
datePanel.onclick = event => {
  const button = event.target.closest('button');
  if (!button || !activeDate) return;
  if (button.dataset.month) {
    const direction = Number(button.dataset.month);
    shownMonth = utcDate(shownMonth.getUTCFullYear(),shownMonth.getUTCMonth()+direction,1);
    renderCalendar();
    datePanel.querySelector(`[data-month="${direction}"]`).focus();
  } else if ('day' in button.dataset) {
    const input = activeDate;
    input.value = button.dataset.day;
    datePanel.hidePopover();
    syncDateControls();
    dateControls.get(input).focus();
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }
};
window.addEventListener('resize',positionCalendar);
window.addEventListener('scroll',positionCalendar,true);
syncDateControls();
