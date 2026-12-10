'use strict';
const $ = s => document.querySelector(s);
const GRAMS_PER_OUNCE = 28.349523125;
const preferredPortionUnit = () => state.user?.units === 'metric' ? 'g' : 'oz';
const portionQuantity = grams => preferredPortionUnit() === 'g' ? grams : grams / GRAMS_PER_OUNCE;
const portionText = grams => `${fmt(portionQuantity(grams))} ${preferredPortionUnit()}`;
const massUnits = new Set(['g', 'kg', 'oz', 'lb']);
const keys = ['calories','protein','carbs','fat'];
const labels = ['Calories','Protein','Carbs','Fat'];
const trendBarColors = Object.fromEntries(keys.map(key => [key,`var(--nutrient-${key})`]));
const meals = ['Breakfast','Lunch','Dinner','Snacks'];
const mealIconPaths = [
  '<path d="M4 8h12v4a6 6 0 0 1-12 0V8Zm12 1h2a2.5 2.5 0 0 1 0 5h-2M3 21h17"/>',
  '<path d="M3 11h18a9 9 0 0 1-18 0Zm5-4 2-3m3 3 2-3M8 21h8"/>',
  '<path d="M20.8 15.3A9 9 0 0 1 8.7 3.2 9 9 0 1 0 20.8 15.3Z"/>',
  '<path d="M12 8c-3-3-8-1-8 4s4 9 6 8l2-1 2 1c2 1 6-3 6-8s-5-7-8-4Zm0 0c0-3 1-5 4-5"/>',
];

function mealIcon(index) {
  return `<svg class="meal-icon" viewBox="0 0 24 24" aria-hidden="true">${mealIconPaths[index]}</svg>`;
}
const today = () => {const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;};
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtKcal = n => Math.round(Number(n)).toLocaleString();
const fmtNutrient = (key, value) => key === 'calories' ? fmtKcal(value) : fmt(value);
const fmt = n => Number(n).toLocaleString(undefined,{maximumFractionDigits:1});
let state={user:null,goals:{},entries:[],date:today(),page:'dashboard',period:'7'};
let registering=false, editId=null, selectedFood=null, photo='', source='Manual entry', searchResults=[], searchSerial=0, loadSerial=0, analyticsSerial=0, toastTimer, conversionSerial=0, conversionNote='', analyticsData=null;
let entryQuantity = 0;
const nutritionPer100 = (values, grams) => Object.fromEntries(keys.map(key=>[key,values[key]*100/grams]));
async function api(path,method='GET',body){
 const response=await fetch('/api'+path,{method,headers:method==='GET'?{}:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok){if(response.status===401 && !['/login','/register','/me'].includes(path)){showAuth();}throw new Error(data.error||'Request failed.');}return data;
}
function toast(text){$('#toast').textContent=text;$('#toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('show'),4000);}
function guard(fn){return async e=>{try{await fn(e);}catch(err){toast(err.message);}};}
function showAuth(){selectedChartDate=null;recentIntake=null;weekIntake=null;weekRequest++;$('#week-calendar-days').replaceChildren();$('#week-bars').replaceChildren();$('#recent-trend').textContent='Loading Intake…';$('#onboard-profile').hidden=true;state.user=null;$('#app').hidden=true;$('#auth').hidden=false;$('#entry-dialog').close();$('#log-chooser').close();}
async function boot(){
  const url = new URL(location.href);
  if (url.searchParams.get('demo') === '1') {
    url.searchParams.delete('demo');
    history.replaceState(null, '', url);
    showAuth();
    $('#explore-demo').click();
    return;
  }
  try{state.user=await api('/me');await enterApp();}catch(e){showAuth();}}
let recentIntake = null;
let weekIntake = null;
let weekRequest = 0;
const weekDay = new Intl.DateTimeFormat('en-US', {weekday:'short',timeZone:'UTC'});
const weekMonth = new Intl.DateTimeFormat('en-US', {month:'short',day:'numeric',timeZone:'UTC'});

function addCalendarDays(date, delta) {
  const result = new Date(date+'T00:00:00Z');
  result.setUTCDate(result.getUTCDate()+delta);
  return result.toISOString().slice(0,10);
}

function calendarWeek(date) {
  const weekday = new Date(date+'T00:00:00Z').getUTCDay();
  const start = addCalendarDays(date,-((weekday+6)%7));
  return {start,end:addCalendarDays(start,6)};
}

async function loadCalendarWeek(force = false) {
  const {end} = calendarWeek(state.date);
  if (!force && weekIntake?.end === end) return;
  const request = ++weekRequest;
  const user = state.user;
  const intake = recentIntake?.end === end && force ? recentIntake : await api('/analytics?period=7&today='+end);
  if (request !== weekRequest || user !== state.user || calendarWeek(state.date).end !== end) return;
  weekIntake = {...intake,end};
  renderCalendarWeek();
}

function dashboardTargets(day, savedTargets) {
  return day === today() ? state.goals : savedTargets || state.goals;
}

function miniNutritionRings(row, targets) {
  return `<svg class="week-rings" viewBox="0 0 44 44" aria-hidden="true">
    ${['protein','carbs','fat'].map((key,index) => {
      const radius = 18-index*5;
      const progress = row && targets?.[key] ? Math.min(100,row[key]/targets[key]*100) : 0;
      const dash = progress >= 100 ? '' : `stroke-dasharray="${progress} 100"`;
      return `<g class="ring-${key}"><circle class="ring-track" cx="22" cy="22" r="${radius}"/>
        ${progress > 0 ? `<circle class="ring-fill" cx="22" cy="22" r="${radius}" pathLength="100" ${dash}/>` : ''}</g>`;
    }).join('')}
  </svg>`;
}

function renderCalendarWeek() {
  const {start,end} = calendarWeek(state.date);
  const dateObject = value => new Date(value+'T00:00:00Z');
  const rows = new Map((weekIntake?.end === end ? weekIntake.days : []).map(row=>[row.date,row]));
  const hasLoadedWeek = weekIntake?.end === end;
  $('#week-month').textContent = weekMonth.formatRange(dateObject(start),dateObject(end));
  $('#today').hidden = state.date === today();
  const focus = document.activeElement?.dataset.calendarDay;
  $('#week-calendar-days').innerHTML = Array.from({length:7},(_,index)=>{
    const day = addCalendarDays(start,index), date = dateObject(day);
    const row = rows.get(day);
    const targets = dashboardTargets(day,row?.targets);
    const status = row
      ? `${fmtKcal(row.calories)} kcal · ${row.targets ? 'Saved' : 'Current'} Macro Targets`
      : !hasLoadedWeek ? 'Loading' : 'No Food Logged';
    const label = `${weekDay.format(date)}, ${weekMonth.format(date)}. ${status}`;
    return `<button type="button" class="calendar-day" data-calendar-day="${day}" aria-label="${label}" title="${label}" aria-pressed="${day===state.date}" ${day===today()?'aria-current="date"':''}>
      <span class="calendar-weekday">${weekDay.format(date)}</span>
      <strong>${date.getUTCDate()}</strong>
      ${miniNutritionRings(row,targets)}
    </button>`;
  }).join('');
  if (focus) $('#week-calendar-days').querySelector(`[data-calendar-day="${focus}"]`)?.focus({preventScroll:true});
}

$('#week-calendar-days').onclick = guard(async event => {
  const button = event.target.closest('[data-calendar-day]');
  if (button) await setDate(button.dataset.calendarDay);
});

let intakeEnd = null;

async function loadRecent(refreshWeek = true) {
  const user = state.user;
  const date = intakeEnd || state.date;
  const data = await api('/analytics?period=7&today='+date);
  if (user !== state.user || date !== (intakeEnd || state.date)) return;
  recentIntake = data;
  renderRecent();
  if (refreshWeek) await loadCalendarWeek(true);
}

function renderRecent() {
  if (!recentIntake) return;
  const values = new Map((recentIntake.days || []).map(day => [day.date, day.calories]));
  const max = Math.max(1, ...values.values());
  const end = new Date((recentIntake.end || today())+'T00:00:00Z');
  $('#recent-trend').textContent = recentIntake.logged_days
    ? `${fmtKcal(recentIntake.averages.calories)} kcal Avg · ${recentIntake.logged_days}/7 Logged`
    : 'No Meals Logged in This Period';
  $('#week-bars').innerHTML = Array.from({length:7}, (_,index) => {
    const day = new Date(end);
    day.setUTCDate(end.getUTCDate() - 6 + index);
    const date = day.toISOString().slice(0,10);
    const calories = values.get(date);
    const description = `${weekDay.format(day)}, ${date}: ${calories == null ? 'No Food Logged' : fmtKcal(calories)+' kcal'}`;
    return `<button type="button" class="week-day" data-week-date="${date}" aria-label="${description}" title="${description}" aria-pressed="${date===state.date}">
      <span class="week-track" aria-hidden="true"><span class="${calories == null?'week-missing':'week-fill'}" style="--bar-size:${calories == null?0:calories/max*100}%"></span></span>
      <span class="week-label">${weekDay.format(day)}</span>
    </button>`;
  }).join('');
}

$('#week-bars').onclick = guard(async event => {
  const button = event.target.closest('[data-week-date]');
  if (!button) return;
  const date = button.dataset.weekDate;
  await setDate(date, {keepIntakeRange: true});
  $('#week-bars').querySelector(`[data-week-date="${date}"]`)?.focus({preventScroll:true});
});

for (const link of $('#account-menu').querySelectorAll('a')) {
  link.onclick = () => $('#account-menu').hidePopover();
}
$('#account-logout').addEventListener('click', () => {
  if ($('#account-menu').matches(':popover-open')) $('#account-menu').hidePopover();
});

function displayName(name) {
  return name.trim().replace(/^\p{L}/u, letter => letter.toLocaleUpperCase());
}

const foodTitleMinorWords = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
const foodNameUnits = new Set(['g', 'kg', 'mg', 'mcg', 'oz', 'lb', 'ml', 'tsp', 'tbsp', 'fl', 'kcal']);

function foodDisplayName(name) {
  return name.replace(/\p{L}[\p{L}\p{N}’']*/gu, (word, offset) => {
    if (foodNameUnits.has(word) || (offset > 0 && foodTitleMinorWords.has(word))) return word;
    if (word !== word.toLocaleLowerCase()) return word;
    return word.replace(/^\p{L}/u, letter => letter.toLocaleUpperCase());
  });
}

async function enterApp(){intakeEnd=null;if(state.user.demo_date) state.date=state.user.demo_date;state.goals=await api('/goals');$('#auth').hidden=true;$('#app').hidden=false;$('#user-name').textContent=displayName(state.user.name);renderAvatars();$('#greeting').textContent=`Your Day, ${displayName(state.user.name).split(/\s+/)[0]}`;$('#account-email').textContent=state.user.guest?'Guest Session · Access lasts up to 7 days in this browser.':`Signed in as ${state.user.email}`;renderGoals();await loadEntries();await loadRecent();await route();}
$('#auth-switch').onclick=()=>{registering=!registering;$('#name-field').hidden=!registering;$('#auth-name').required=registering;$('#auth-title').textContent=registering?'Start Something Good.':'Welcome Back.';$('#auth-copy').textContent=registering?'Create your own space for a more mindful everyday.':'Sign in to pick up where you left off.';$('#auth-submit').textContent=registering?'Create Account ↗':'Sign In ↗';$('#switch-text').textContent=registering?'Already tracking?':'New here?';$('#auth-switch').textContent=registering?'Sign In':'Create an Account';$('#auth-password').autocomplete=registering?'new-password':'current-password';$('#auth-error').textContent='';};
$('#auth-form').onsubmit=async e=>{e.preventDefault();$('#auth-submit').disabled=true;$('#auth-error').textContent='';try{await api(registering?'/register':'/login','POST',{name:$('#auth-name').value,email:$('#auth-email').value,password:$('#auth-password').value});state.user=await api('/me');$('#auth-password').value='';await enterApp();if(registering)$('#onboard-profile').hidden=false;}catch(err){$('#auth-error').textContent=err.message;}finally{$('#auth-submit').disabled=false;}};
$('#explore-demo').onclick = $('#continue-guest').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  $('#auth-error').textContent = '';
  try {
    await api('/guest','POST',{demo:button.id==='explore-demo'});
    state.user = await api('/me');
    await enterApp();
  } catch (error) {
    $('#auth-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

function renderAvatars() {
  for (const id of ['avatar','mobile-avatar','settings-avatar']) {
    const spot = $('#'+id);
    const avatar = state.user.avatar;
    if (avatar) {
      const image = document.createElement('img');
      image.src = avatar;
      image.alt = '';
      spot.replaceChildren(image);
    } else {
      spot.textContent = Array.from(state.user.name.trim())[0]?.toUpperCase() || 'N';
    }
  }
  $('#delete-avatar').hidden = !state.user.avatar;
}

async function saveAvatar(avatar) {
  const result = await api('/avatar','PUT',{avatar});
  state.user.avatar = result.avatar;
  renderAvatars();
  toast(avatar ? 'Profile photo updated.' : 'Profile photo removed.');
}
$('#choose-avatar').onclick = () => $('#avatar-photo').click();
$('#avatar-photo').onchange = guard(async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  await saveAvatar(await readImage(file));
});
$('#delete-avatar').onclick = guard(() => saveAvatar(''));

$('#account-logout').onclick=guard(async()=>{await api('/logout','POST',{});state.entries=[];showAuth();});
async function route(){if(!state.user)return;let page=location.hash.slice(1)||'dashboard';if(!['dashboard','diary','analytics','settings','plan','progress'].includes(page))page='dashboard';const changed = state.page !== page;state.page=page;$('.phone-preview-link').href='?mobile=1#'+page;document.querySelectorAll('.page').forEach(el=>el.hidden=el.id!=='page-'+page);if(changed)window.scrollTo(0,0);document.querySelectorAll('[data-page],[data-account-page],[data-trends-page]').forEach(link => {
  const active = (link.dataset.page || link.dataset.accountPage || link.dataset.trendsPage) === page
    || (link.dataset.page === 'analytics' && page === 'progress');
  link.classList.toggle('active', active);
  if (active) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
});document.querySelectorAll('[popovertarget=account-menu]').forEach(button=>button.classList.toggle('active',['plan','settings'].includes(page)));$('#breadcrumb').textContent={dashboard:'Your Daily Overview',diary:'Food Diary',analytics:'Your Nutrition Patterns',settings:'Profile and Goals',plan:'My Plan',progress:'Weight & Progress'}[page];if(page==='analytics')await loadAnalytics();else if(typeof refreshWellness==='function')await refreshWellness(page);}
window.addEventListener('hashchange',guard(route));
async function loadEntries(){const serial=++loadSerial;const date=state.date;const [rows,history]=await Promise.all([api('/entries?date='+date),api('/goals?date='+date)]);if(serial!==loadSerial)return;state.entries=rows;state.dateGoals=history.targets;$('#meal-suggestions').replaceChildren();$('#dashboard-date').value=state.date;$('#diary-date').value=state.date;syncDateControls();renderDashboard();renderDiary();}
async function setDate(date, {keepIntakeRange = false} = {}) {
  intakeEnd = keepIntakeRange ? recentIntake?.end || state.date : null;
  state.date = date;
  renderCalendarWeek();
  if (state.page === 'dashboard') renderDashboardWeight(wellnessState.weights || []);
  await Promise.all([loadEntries(),loadCalendarWeek(),keepIntakeRange ? undefined : loadRecent(false)]);
}
$('#dashboard-date').onchange=guard(e=>setDate(e.target.value));$('#diary-date').onchange=guard(e=>setDate(e.target.value));
$('#diary-prev').onclick=guard(()=>setDate(addCalendarDays(state.date,-1)));
$('#diary-next').onclick=guard(()=>setDate(addCalendarDays(state.date,1)));
$('#prev-day').onclick=guard(()=>setDate(addCalendarDays(state.date,-7)));
$('#next-day').onclick=guard(()=>setDate(addCalendarDays(state.date,7)));
$('#today').onclick=guard(()=>setDate(today()));
function totals(entries=state.entries){return Object.fromEntries(keys.map(k=>[k,entries.reduce((sum,e)=>sum+e[k],0)]));}
function renderDashboard() {
  const consumed = totals();
  const usingCurrentTarget = state.date !== today() && !state.dateGoals;
  const target = dashboardTargets(state.date,state.dateGoals);
  const calorieGoal = target?.calories;
  const percent = calorieGoal ? Math.min(100, Math.round(100 * consumed.calories / calorieGoal)) : 0;
  const difference = calorieGoal - consumed.calories;
  $('#nutrition-cards').innerHTML = `<article class="nutrition-card calorie-summary">
    <div><div class="card-label">Calories</div><div class="card-value">${fmtKcal(consumed.calories)}<small>kcal</small></div></div>
    <div class="calorie-goal">
      <div class="card-goal">${calorieGoal ? `of ${fmtKcal(calorieGoal)} kcal Target` : 'No Saved Target'}</div>
      ${calorieGoal ? `<div class="progress" role="progressbar" aria-label="Calorie Goal" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
        <div class="card-bottom">${fmtKcal(Math.abs(difference))} kcal ${difference < 0 ? 'Over Target' : 'Left'}</div>` : ''}
    </div>
  </article>`;

  $('#dashboard-meals').innerHTML = meals.map((meal, i) => {
    const entries = state.entries.filter(entry => entry.meal === meal);
    return `<div class="meal-summary">${mealIcon(i)}<strong>${meal}</strong>
      <div class="meal-energy">${entries.length ? `${fmtKcal(totals(entries).calories)} <small>kcal</small>` : '—'}</div></div>`;
  }).join('');
  renderMacroGoals(consumed, target);
  $('#macro-no-goals').hidden = !usingCurrentTarget || !state.entries.length;
  renderCalendarWeek();
  renderRecent();
}

function renderMacroGoals(consumed, target) {
  const macros = [
    {key:'protein', label:'Protein', radius:49},
    {key:'carbs', label:'Carbs', radius:36},
    {key:'fat', label:'Fat', radius:23},
  ];
  const closed = target ? macros.filter(({key}) => consumed[key] >= target[key]).length : 0;
  $('#macro-rings').innerHTML = macros.map(({key, radius}) => {
    const progress = target?.[key] ? consumed[key] / target[key] * 100 : 0;
    const firstLap = Math.min(progress, 100);
    const overGoal = progress > 100;
    const latestLap = overGoal ? (progress % 100 || 100) : 0;
    const circle = (className, length, gradient = false) => {
      const dash = length === 100 ? '' : `stroke-dasharray="${length} 100"`;
      return `<circle class="${className}" cx="60" cy="60" r="${radius}" pathLength="100" ${dash}${gradient ? ` style="stroke:url(#ring-gradient-${key})"` : ''}/>`;
    };
    const angle = latestLap / 100 * 2 * Math.PI;
    const tip = latestLap > 0 && latestLap < 100
      ? `<g mask="url(#ring-mask-${key})">
        <circle class="ring-tip" cx="${60 + radius * Math.cos(angle)}" cy="${60 + radius * Math.sin(angle)}" r="5"/>
      </g>`
      : '';
    const gradient = latestLap > 0 ? `<defs><linearGradient id="ring-gradient-${key}" gradientUnits="userSpaceOnUse" x1="${60 + radius}" y1="60" x2="${latestLap > 70 ? 60 - radius : 60 + radius * Math.cos(angle)}" y2="${latestLap > 70 ? 60 + radius : 60 + radius * Math.sin(angle)}">
      <stop offset="0" stop-color="var(--ring)"/><stop offset="1" stop-color="var(--ring-over)"/>
    </linearGradient>
    ${tip ? `<mask id="ring-mask-${key}" maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
      <circle cx="60" cy="60" r="${radius}" stroke="white"/>
    </mask>` : ''}
    </defs>` : '';
    // The new lap starts at the first lap's color and deepens toward its tip.
    return `<g class="ring-${key}">
      ${gradient}<circle class="ring-track" cx="60" cy="60" r="${radius}"/>
      ${firstLap > 0 ? circle('ring-fill', firstLap) : ''}
      ${latestLap > 0 ? circle('ring-over', latestLap, true) + tip : ''}
    </g>`;
  }).join('');
  $('#macro-count').textContent = target ? `${closed}/3` : '—';
  $('#macro-legend').innerHTML = macros.map(({key,label}) => {
    const progress = target?.[key] ? consumed[key] / target[key] * 100 : null;
    const aboveGoal = progress > 100;
    const status = progress === 100
      ? '<span class="macro-check" role="img" aria-label="Target Reached">✓</span>' : '';
    return `<li class="ring-${key}"><i aria-hidden="true"></i><span>${label}</span>
      <span class="macro-amount"><strong${aboveGoal ? ' class="macro-above-goal" title="Above target"' : ''}>${fmt(consumed[key])}</strong>${aboveGoal ? ` <small class="over-amount" title="Above target">(+${fmt(consumed[key] - target[key])})</small>` : ''}${target ? ` / ${fmt(target[key])}` : ''} g</span>
      ${status}</li>`;
  }).join('');
}
function renderDiary() {
  const intake = totals();
  const count = state.entries.length;
  $('#diary-total').textContent = `${count} ${count===1?'Food':'Foods'} · ${fmtKcal(intake.calories)} kcal`;
  $('#diary-meals').innerHTML = meals.map((meal,index)=>{
    const entries = state.entries.filter(entry=>entry.meal===meal);
    const content = entries.length
      ? entries.map(renderDiaryEntry).join('')
      : '<div class="empty">Nothing Logged Yet</div>';
    return `<section class="panel">
      <div class="panel-heading"><div><h2 class="meal-heading">${mealIcon(index)} ${meal}</h2>
      <small class="muted">${fmtKcal(totals(entries).calories)} kcal</small></div>
      <button data-add-meal="${meal}" class="text-button">＋ Add Food</button></div>${content}</section>`;
  }).join('');
}

function nutritionChips(values, abbreviate=false) {
  const tags = keys.slice(1).map((key,index) => {
    const label = labels[index+1];
    const value = fmt(values[key]);
    return `<span class="macro-chip trend-${key}" role="group" aria-label="${label}: ${value} grams">
      <b aria-hidden="true">${abbreviate ? label[0] : label}</b> <span aria-hidden="true">${value} g</span></span>`;
  }).join('');
  return `<div class="entry-macros" role="group" aria-label="Macronutrients">${tags}</div>`;
}

function renderDiaryEntry(entry) {
  const name = esc(foodDisplayName(entry.name));
  return `<div class="entry-row">
    ${entry.photo?`<img src="${esc(entry.photo)}" alt="${name}">`:''}
    <div class="entry-info">
      <strong>${name}</strong><small>${portionText(entry.grams)} · ${fmtKcal(entry.calories)} kcal</small>
      ${nutritionChips(entry,true)}
      ${entry.source && entry.source !== 'Manual entry' ? `<details class="entry-source"><summary>Source</summary><small>${esc(entry.source)}</small></details>` : ''}
    </div>
    <div class="entry-actions">
      <button data-edit="${entry.id}" aria-label="Edit ${name}">Edit</button>
      <button data-delete="${entry.id}" aria-label="Delete ${name}">Delete</button>
    </div>
  </div>`;
}
function renderGoals(){$('#goals-inputs').innerHTML=keys.map((k,i)=>`<label>${labels[i]} (${i?'g':'kcal'})<input name="${k}" value="${state.goals[k]}" type="number" min="0.1" max="100000" step="any" required></label>`).join('');}
$('#goals-form').onsubmit=guard(async e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.target));state.goals=await api('/goals','PUT',values);renderDashboard();toast('Your goals have been updated.');});
function openEntry(entry=null,meal='Breakfast'){
 entryRevision++;
 if(typeof submitPlanned==='function'){planningMode=false;plannedEditId=null;}
 $('#entry-date').disabled=false;$('#entry-meal').disabled=false;
 editId = entry?.id || null;
 selectedFood = entry?.grams > 0 ? {...nutritionPer100(entry,entry.grams),external_id:entry.external_id} : null;
 photo = entry?.photo || '';
 source = entry?.source || 'Manual entry';
 searchSerial++;
 conversionSerial++;
 conversionNote = '';
 $('#entry-form').reset();
 const grams = entry?.grams ?? (preferredPortionUnit() === 'g' ? 100 : 4 * GRAMS_PER_OUNCE);
 setEntryPortion(grams);
 $('#entry-factor').value = '';
 $('#conversion-field').hidden = true;
 $('#conversion-note').textContent = '';
 $('#duplicate-warning').hidden = true;
 $('#entry-title').textContent = entry ? 'Edit Your Meal' : 'Log a Meal';
 $('#save-entry').disabled = false;
 $('#entry-name').value = entry?.name || '';
 $('#entry-date').value = entry?.date || state.date;
 $('#entry-meal').value = entry?.meal || meal;
 $('#entry-nutrients').innerHTML = keys.map((key,index) =>
   `<label>${labels[index]} (${index?'g':'kcal'})<input id="entry-${key}" type="number" min="0" max="100000" step="any" required value="${entry?.[key]??''}" placeholder="0"></label>`
 ).join('');
 $('#search-results').replaceChildren();
 $('#entry-error').textContent = '';
 $('#search-info').textContent = 'Search by food name or portion.';
 $('#nutrition-mode').textContent = 'Nutrition for This Portion';
 updatePhoto();
 updateEntryTotal();
 syncDateControls();
 $('#entry-dialog').showModal();
 $('.entry-scroll').scrollTop = 0;
}
function setEntryPortion(grams) {
  $('#entry-grams').value = grams;
  $('#entry-unit').value = preferredPortionUnit();
  setEntryQuantity(portionQuantity(grams));
  $('#entry-portion-label').textContent = `Portion (${preferredPortionUnit()})`;
}
function setEntryQuantity(quantity) {
  entryQuantity = quantity;
  if (quantity > 0) $('#entry-quantity').value = Math.max(.01,Number(quantity.toFixed(2)));
}
document.querySelectorAll('.add-food').forEach(button => button.onclick = () => openLogChooser());
function confirmDeleteEntry(row) {
  const dialog = $('#delete-entry-dialog');
  $('#delete-entry-name').textContent = foodDisplayName(row.name);
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'delete'), {once:true});
    dialog.showModal();
  });
}

document.addEventListener('click',guard(async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.addMeal)openLogChooser(b.dataset.addMeal);if(b.dataset.edit)openEntry(state.entries.find(x=>x.id===Number(b.dataset.edit)));if(b.dataset.delete){const row=state.entries.find(x=>x.id===Number(b.dataset.delete));if(row && await confirmDeleteEntry(row)){await api('/entries/'+row.id,'DELETE',{});await loadEntries();await loadRecent();toast('Food removed.');}}if(b.dataset.food!==undefined){selectedFood=searchResults[Number(b.dataset.food)];$('#entry-factor').value='';source=selectedFood.source;$('#entry-name').value=selectedFood.name;await convertPortion(true);$('#search-results').innerHTML='';$('#nutrition-mode').textContent='Nutrients calculated per 100 g. Adjust the portion to recalculate; review before saving.';}}));
function closeDialog(){$('#entry-dialog').close();searchSerial++;conversionSerial++;}$('#close-dialog').onclick=closeDialog;
async function search(){const q=$('#food-query').value.trim();const serial=++searchSerial;$('#search-button').disabled=true;$('#search-info').textContent='Searching…';try{const parsed=await api('/parse','POST',{text:q||'food'});if(serial!==searchSerial)return;setEntryQuantity(parsed.quantity);$('#entry-unit').value=parsed.unit;$('#entry-portion-label').textContent=`Portion (${parsed.unit})`;$('#entry-factor').value='';$('#entry-name').value=parsed.query;selectedFood=null;source='Manual entry';await convertPortion();const data=await api('/search?q='+encodeURIComponent(q?parsed.query:''));if(serial!==searchSerial)return;searchResults=data.foods;$('#search-info').textContent=data.message;$('#search-results').innerHTML=searchResults.length?searchResults.map((f,i)=>`<button type="button" class="search-result" data-food="${i}"><span>${esc(foodDisplayName(f.name))}</span><small>${fmtKcal(f.calories)} kcal / 100 g ＋</small></button>`).join(''):'<p class="footnote">No results. Try another search or enter nutrition manually.</p>';}catch(err){if(serial===searchSerial)$('#search-info').textContent=err.message;}finally{$('#search-button').disabled=false;}}
$('#search-button').onclick=search;$('#food-query').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();search();}};
function updateEntryTotal() {
  const values = Object.fromEntries(keys.map(key=>[key,Number($('#entry-'+key)?.value||0)]));
  $('#portion-energy').textContent = fmtKcal(values.calories) + ' kcal';
  $('#entry-total').innerHTML = `<div class="entry-total-energy"><span>Portion Total</span><strong>${fmtKcal(values.calories)} <small>kcal</small></strong></div>
    ${nutritionChips(values)}`;
}
async function convertPortion(usePreferredUnit = false) {
  const serial = ++conversionSerial;
  const unit = $('#entry-unit').value;
  const per100 = selectedFood;
  $('#conversion-field').hidden = massUnits.has(unit);
  $('#save-entry').disabled = true;
  const request = {name:$('#entry-name').value,quantity:entryQuantity,unit,per100};
  if ($('#entry-factor').value) request.grams_per_unit = Number($('#entry-factor').value);
  try {
    const result = await api('/portion','POST',request);
    if (serial !== conversionSerial) return;
    if (per100 !== selectedFood) return convertPortion(usePreferredUnit);
    $('#entry-grams').value = result.grams;
    if (usePreferredUnit) {
      setEntryPortion(result.grams);
      $('#conversion-field').hidden = true;
      $('#entry-factor').value = '';
    }
    conversionNote = result.note;
    $('#conversion-note').textContent = usePreferredUnit || massUnits.has(unit) ? '' : result.note;
    $('#entry-error').textContent = '';
    if (result.nutrition) for (const key of keys) $('#entry-'+key).value = result.nutrition[key];
    updateEntryTotal();
    $('#save-entry').disabled = false;
  } catch (error) {
    if (serial === conversionSerial) $('#conversion-note').textContent = error.message;
  }
}
$('#entry-quantity').oninput = event => {
  entryQuantity = Number(event.target.value);
  void convertPortion();
};
$('#entry-quantity').onblur = () => setEntryQuantity(entryQuantity);
$('#entry-unit').onchange=()=>{$('#entry-factor').value='';convertPortion();};
$('#entry-factor').oninput=()=>convertPortion();
$('#entry-nutrients').addEventListener('input',()=>{
  if(source!=='Manual entry'&&!source.includes('user adjusted')) source+=' • user adjusted';
  const fields = keys.map(key=>$('#entry-'+key));
  const grams = Number($('#entry-grams').value);
  if (grams > 0 && fields.every(field=>field.value !== '' && field.validity.valid)) {
    const values = Object.fromEntries(fields.map((field,index)=>[keys[index],Number(field.value)]));
    selectedFood = {...selectedFood,...nutritionPer100(values,grams)};
  }
  updateEntryTotal();
});
$('#entry-name').addEventListener('change',()=>{if(!massUnits.has($('#entry-unit').value))convertPortion();});
let visionRequest = 0;
function updatePhoto() {
  visionRequest++;
  $('label[for=food-query]').textContent = photo ? 'What’s in this photo?' : 'Find a Food';
  $('#photo-wrap').hidden = !photo;
  $('#photo-preview').src = photo || '';
  $('#photo-recognition').open = false;
  $('#vision-key').value = '';
  $('#vision-status').textContent = '';
  $('#vision-results').replaceChildren();
  $('#identify-food').disabled = false;
}

$('#identify-food').onclick = async () => {
  const key = $('#vision-key').value.trim();
  const status = $('#vision-status');
  if (!photo || !key) {
    status.textContent = 'Attach a photo and enter your OpenAI API key.';
    return;
  }
  const request = ++visionRequest;
  const revision = entryRevision;
  const results = $('#vision-results');
  $('#identify-food').disabled = true;
  results.replaceChildren();
  status.textContent = 'Identifying food…';
  try {
    const {foods} = await api('/photo-suggestions', 'POST', {photo, key});
    if (request !== visionRequest || revision !== entryRevision) return;
    status.textContent = foods.length ? 'Choose a suggestion to look up nutrition.' : 'No food identified. Try food search below.';
    for (const name of foods) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'search-result';
      button.textContent = name;
      button.onclick = () => {
        $('#food-query').value = name;
        $('#photo-recognition').open = false;
        void search();
        $('#food-query').focus();
      };
      results.append(button);
    }
  } catch (error) {
    if (request === visionRequest && revision === entryRevision) status.textContent = error.message;
  } finally {
    if (request === visionRequest) $('#identify-food').disabled = false;
  }
};

function readImage(file) {
  if (file.size > 2 * 1024 * 1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) {
    return Promise.reject(new Error('Choose a JPG, PNG or WebP image under 2 MB.'));
  }
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not open this image. Try another photo.'));
    reader.readAsDataURL(file);
  });
}

let chooserMeal = 'Breakfast';
let entryRevision = 0;
const logChooser = $('#log-chooser');
const cameraVideo = $('#camera-video');
const cameraShot = $('#camera-shot');
const cameraCapture = $('#camera-capture');
const cameraStatus = $('#camera-status');
let cameraRequest = 0;

function stopMealCamera() {
  cameraRequest++;
  cameraVideo.srcObject?.getTracks().forEach(track => track.stop());
  cameraVideo.srcObject = null;
  cameraCapture.disabled = true;
}

function resetMealCamera() {
  stopMealCamera();
  cameraShot.removeAttribute('src');
  $('#meal-camera').hidden = true;
  $('.log-options').hidden = false;
  $('#log-chooser-title').textContent = 'Log a Meal';
}

function mealPhotoData(image, width, height) {
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', .82);
  if (!data.startsWith('data:image/jpeg;base64,')) throw new Error('Could not create a photo.');
  return data;
}

async function readMealPhoto(file) {
  if (file.size <= 2 * 1024 * 1024 && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    return readImage(file);
  }
  let image;
  try {
    image = await createImageBitmap(file);
    return mealPhotoData(image, image.width, image.height);
  } catch {
    throw new Error('Could not open this image. Try a JPEG, PNG, or WebP photo.');
  } finally {
    image?.close();
  }
}

function showCameraFallback(message) {
  stopMealCamera();
  $('#camera-preview').hidden = true;
  cameraStatus.textContent = message;
  cameraStatus.hidden = false;
  cameraCapture.hidden = true;
  $('#camera-fallback').hidden = false;
}

async function startMealCamera() {
  entryRevision++;
  stopMealCamera();
  const request = cameraRequest;
  $('#chooser-error').hidden = true;
  $('.log-options').hidden = true;
  $('#meal-camera').hidden = false;
  $('#log-chooser-title').textContent = 'Take Photo';
  $('#camera-preview').hidden = true;
  cameraVideo.hidden = true;
  cameraShot.hidden = true;
  cameraShot.removeAttribute('src');
  cameraStatus.textContent = 'Starting camera…';
  cameraStatus.hidden = false;
  cameraCapture.hidden = false;
  $('#camera-fallback').hidden = true;
  $('#camera-live-actions').hidden = false;
  $('#camera-review-actions').hidden = true;
  $('#camera-back').focus({preventScroll: true});

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {facingMode: {ideal: 'environment'}, width: {ideal: 1280}, height: {ideal: 960}},
    });
    if (request !== cameraRequest || !logChooser.open) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraVideo.srcObject = stream;
    cameraVideo.hidden = false;
    $('#camera-preview').hidden = false;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (request === cameraRequest && logChooser.open) {
        showCameraFallback('The camera disconnected. Open the system camera or choose a photo.');
      }
    });
    await cameraVideo.play();
    if (request !== cameraRequest || !logChooser.open) return;
    cameraStatus.hidden = true;
    cameraCapture.disabled = false;
  } catch (error) {
    if (request !== cameraRequest || !logChooser.open) return;
    const message = error.name === 'NotAllowedError'
      ? 'Camera access is blocked. Open the system camera or choose a photo.'
      : 'The camera is unavailable. Open the system camera or choose a photo.';
    showCameraFallback(message);
  }
}

function openMealPhoto(data) {
  logChooser.close();
  openEntry(null, chooserMeal);
  photo = data;
  updatePhoto();
}

function openLogChooser(meal = 'Breakfast') {
  chooserMeal = meal;
  entryRevision++;
  resetMealCamera();
  $('#chooser-error').hidden = true;
  logChooser.showModal();
}
logChooser.addEventListener('close', () => { if (!logChooser.open) resetMealCamera(); });
window.addEventListener('pagehide', resetMealCamera);
$('#close-log-chooser').onclick = () => logChooser.close();
$('#choose-camera').onclick = () => {
  if (navigator.mediaDevices?.getUserMedia) void startMealCamera();
  else $('#chooser-camera').click();
};
$('#choose-library').onclick = () => $('#chooser-library').click();
$('#choose-manual').onclick = () => {
  logChooser.close();
  openEntry(null, chooserMeal);
};
$('#camera-back').onclick = () => {
  entryRevision++;
  resetMealCamera();
  $('#chooser-error').hidden = true;
  $('#choose-camera').focus();
};
$('#camera-fallback').onclick = () => $('#chooser-camera').click();
$('#camera-retake').onclick = startMealCamera;
$('#camera-use').onclick = () => openMealPhoto(cameraShot.getAttribute('src'));
cameraCapture.onclick = () => {
  if (!cameraVideo.videoWidth || !cameraVideo.videoHeight) return;
  try {
    cameraShot.src = mealPhotoData(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight);
  } catch {
    showCameraFallback('Could not capture this photo. Open the system camera or choose a photo.');
    return;
  }
  stopMealCamera();
  cameraVideo.hidden = true;
  cameraShot.hidden = false;
  $('#camera-live-actions').hidden = true;
  $('#camera-review-actions').hidden = false;
  $('#camera-use').focus({preventScroll: true});
};
async function chooseMealPhoto(event) {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  const revision = ++entryRevision;
  $('#chooser-error').hidden = true;
  try {
    const data = await readMealPhoto(file);
    if (revision === entryRevision && logChooser.open) openMealPhoto(data);
  } catch (error) {
    if (revision !== entryRevision || !logChooser.open) return;
    $('#chooser-error').textContent = error.message;
    $('#chooser-error').hidden = false;
  }
}
$('#chooser-camera').onchange = $('#chooser-library').onchange = chooseMealPhoto;

$('#remove-photo').onclick = () => {
  entryRevision++;
  photo = '';
  updatePhoto();
};
$('#entry-form').onsubmit=async e=>{e.preventDefault();$('#save-entry').disabled=true;$('#entry-error').textContent='';try{const entry={name:$('#entry-name').value,date:$('#entry-date').value,meal:$('#entry-meal').value,grams:Number($('#entry-grams').value),quantity:entryQuantity,unit:$('#entry-unit').value,conversion_note:conversionNote,external_id:selectedFood?.external_id||'',photo,source};keys.forEach(k=>entry[k]=Number($('#entry-'+k).value));if(typeof submitPlanned==='function'&&await submitPlanned(entry))return;const targetEntries=entry.date===state.date?state.entries:await api('/entries?date='+entry.date);const duplicates=targetEntries.filter(x=>x.id!==editId&&x.date===entry.date&&x.meal===entry.meal&&x.name.toLowerCase()===entry.name.trim().toLowerCase()&&Math.abs(x.grams-entry.grams)<.1);if(duplicates.length&&!confirm('A similar food is already logged for this meal. Save another portion?'))return;const saved=await api('/entries'+(editId?'/'+editId:''),editId?'PUT':'POST',entry);state.date=entry.date;closeDialog();await loadEntries();await loadRecent();if(state.page==='analytics')await loadAnalytics();showDiaryReceipt(entry, saved.id);}catch(err){$('#entry-error').textContent=err.message;}finally{$('#save-entry').disabled=false;}};
$('#period').onchange=guard(async event=>{
  state.period=event.target.value;
  const custom=state.period==='custom';
  $('#custom-range').hidden=!custom;
  if (custom) {
    $('#range-start').value ||= addCalendarDays(today(),-6);
    $('#range-end').value ||= today();
    syncDateControls();
  }
  await loadAnalytics();
});
$('#apply-range').onclick=guard(loadAnalytics);
$('#chart-metric').onchange=()=>{if(analyticsData)drawChart(analyticsData);};
async function loadAnalytics(){const serial=++analyticsSerial;const data=await api('/analytics?period='+state.period+'&today='+today()+(state.period==='custom'?'&start='+$('#range-start').value+'&end='+$('#range-end').value:''));if(serial!==analyticsSerial)return;renderAnalyticsSummary(data);$('#analytics-caption').textContent=`${data.start} – ${data.end} · ${data.logged_days} of ${data.total_days} Days Logged`;const indexed=new Map(data.days.map(d=>[d.date,d]));let all=[];let planIndex=0;let target=null;for(let date=new Date(data.start+'T12:00:00');date<=new Date(data.end+'T12:00:00');date.setDate(date.getDate()+1)){const key=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;while(planIndex<data.target_history.length&&data.target_history[planIndex].start_date<=key)target=data.target_history[planIndex++];all.push({...indexed.get(key)||{date:key,calories:null},targets:target});}
 $('#analytics-table').innerHTML=all.slice().reverse().map(d=>`<tr><td>${esc(d.date)}</td>${keys.map(key=>
   d[key] == null ? '<td aria-label="No Data">—</td>' : `<td>${fmtNutrient(key, d[key])}</td>`
 ).join('')}</tr>`).join('');analyticsData=all;drawChart(all);renderAnalyticsExtras(data);}
function renderAnalyticsSummary(data) {
  $('#analytics-summary').innerHTML = keys.map((key,index)=>{
    const value = data.averages[key];
    return `<article class="trend-stat trend-${key}">
      <span>${index ? labels[index] : 'Average calories'}</span>
      <strong>${value == null ? '—' : fmtNutrient(key, value)}${value == null ? '' : ` <small>${index?'g':'kcal'}</small>`}</strong>
      ${index ? '' : '<small>Daily Averages · Logged Days</small>'}</article>`;
  }).join('');
}

let selectedChartDate = null;
const chartDateLabel = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});

function updateChartSelection() {
  const chart = $('#chart');
  const metric = $('#chart-metric').value;
  const selection = analyticsData?.find(day => day.date === selectedChartDate);
  const hits = chart.querySelectorAll('[data-chart-day]');
  for (const bar of chart.querySelectorAll('[data-bar-day]')) {
    bar.classList.toggle('selected',bar.dataset.barDay===selection?.date);
  }
  for (const [index, hit] of hits.entries()) {
    const selected = hit.dataset.chartDay === selection?.date;
    hit.setAttribute('aria-pressed',String(selected));
    hit.setAttribute('tabindex',selected || (!selection && index===0) ? '0' : '-1');
  }
  const reading = $('#chart-reading');
  if (!selection) {
    reading.textContent = 'Tap a bar to see a day’s total.';
    return;
  }
  const date = chartDateLabel.format(new Date(selection.date+'T00:00:00Z'));
  const value = selection[metric];
  reading.innerHTML = `<span>${date}</span><strong>${value == null ? 'No Food Logged' : fmtNutrient(metric, value)+(metric==='calories'?' kcal':' g')}</strong>`;
}

function drawChart(days) {
  if (!days.length) return;
  const metric = $('#chart-metric').value;
  const unit = metric === 'calories' ? 'kcal' : 'g';
  $('#chart-title').textContent = 'Daily '+labels[keys.indexOf(metric)];
  const width = Math.max(days.length<=7?440:660,days.length*34+80);
  const height=240,left=50,right=18,top=18,bottom=40;
  const plotHeight=height-top-bottom;
  const max = days.reduce((highest,day) => Math.max(highest,day[metric]||0,day.targets?.[metric]||0),1)*1.15;
  const slot=(width-left-right)/days.length;
  const y = value => top+plotHeight*(1-value/max);
  const axes = [], bars = [], line = [], controls = [];
  for (let i=0;i<4;i++) {
    const value=max*i/3;
    axes.push(`<line x1="${left}" y1="${y(value)}" x2="${width-right}" y2="${y(value)}" stroke="var(--line)"/><text x="${left-8}" y="${y(value)+4}" text-anchor="end" fill="var(--muted)" font-size="10">${Math.round(value)}</text>`);
  }
  let previous=null;
  days.forEach((day,index)=>{
    const start=left+slot*index;
    const barWidth=slot*.6;
    const x=start+slot*.2;
    const center=start+slot/2;
    const value=day[metric];
    if (day.targets) {
      const gy=y(day.targets[metric]);
      axes.push(`<line x1="${start}" x2="${start+slot}" y1="${gy}" y2="${gy}" stroke="var(--focus)" stroke-dasharray="5 4"><title>Saved Target: ${day.targets[metric]} ${unit}</title></line>`);
    }
    if (value == null) {
      previous=null;
    } else {
      bars.push(`<rect class="chart-bar" data-bar-day="${day.date}" x="${x}" y="${y(value)}" width="${barWidth}" height="${Math.max(1,plotHeight*value/max)}" rx="4" fill="${trendBarColors[metric]}"/>`);
      const point={x:center,y:y(value)};
      if (previous) line.push(`<line x1="${previous.x}" y1="${previous.y}" x2="${point.x}" y2="${point.y}" class="chart-daily-line"/>`);
      line.push(`<circle cx="${point.x}" cy="${point.y}" r="3" class="chart-daily-dot"/>`);
      previous=point;
    }
    if (days.length<=10 || index%Math.ceil(days.length/8)===0 || index===days.length-1) {
      axes.push(`<text x="${center}" y="${height-14}" text-anchor="middle" fill="var(--muted)" font-size="10">${day.date.slice(5)}</text>`);
    }
    const date = chartDateLabel.format(new Date(day.date+'T00:00:00Z'));
    controls.push(`<rect x="${start}" y="${top-4}" width="${slot}" height="${height-top-5}" rx="5"
      class="chart-hit" data-chart-day="${day.date}" role="button" tabindex="-1"
      aria-label="${date}: ${value == null ? 'No Food Logged' : fmtNutrient(metric, value)+' '+unit}"/>`);
  });
  const chart=$('#chart');
  chart.classList.toggle('short-chart',days.length<=7);
  chart.innerHTML=`<svg viewBox="0 0 ${width} ${height}" role="group" aria-label="Daily ${metric} in ${unit}">
    <g aria-hidden="true">${axes.join('')}${bars.join('')}<g class="trend-${metric}">${line.join('')}</g></g>${controls.join('')}
  </svg>`;
  chart.querySelector('svg').style.width=width>900?width+'px':'100%';
  updateChartSelection();
}

$('#chart').onclick = event => {
  const hit=event.target.closest('[data-chart-day]');
  if (!hit) return;
  selectedChartDate=hit.dataset.chartDay;
  updateChartSelection();
};
$('#chart').onkeydown = event => {
  const hit=event.target.closest('[data-chart-day]');
  if (!hit) return;
  const hits=[...$('#chart').querySelectorAll('[data-chart-day]')];
  const index=hits.indexOf(hit);
  let next;
  if (event.key==='ArrowLeft') next=hits[index-1];
  else if (event.key==='ArrowRight') next=hits[index+1];
  else if (event.key==='Enter'||event.key===' ') next=hit;
  else return;
  event.preventDefault();
  if (!next) return;
  selectedChartDate=next.dataset.chartDay;
  updateChartSelection();
  next.focus();
};

function renderAnalyticsExtras(data) {
  const macros = keys.slice(1).map((key,index) => ({
    key, label:labels[index+1], energy:data.macro_energy[key],
  }));
  const total = macros.reduce((sum, macro) => sum + macro.energy, 0);
  let offset = 0;
  const stops = total ? macros.map(({key,energy}) => {
    const end = offset + energy/total*100;
    const stop = `var(--mix-${key}) ${offset}% ${end}%`;
    offset = end;
    return stop;
  }).join(',') : '';
  $('#analytics-macros').innerHTML = total
    ? `<div class="macro-mix">
        <div class="mix-chart" style="background:conic-gradient(${stops})" aria-hidden="true">
          <div><strong>${fmtKcal(total)}</strong><span>Macro kcal</span></div>
        </div>
        <ul class="mix-legend">${macros.map(({key,label,energy}) =>
          `<li class="mix-${key}"><i aria-hidden="true"></i><span>${label}</span><strong>${fmt(energy/total*100)}%</strong></li>`
        ).join('')}</ul>
      </div>`
    : '<p class="empty">No Macro Energy Logged in This Period</p>';
  $('#comparison-caption').textContent = `Previous: ${data.previous.start} – ${data.previous.end} · ${data.previous.logged_days} Logged Days`;
  const marks = (name, value, max, unit, series) => value == null
    ? `<span class="comparison-missing">${name}: No Data</span>`
    : `<div class="comparison-mark ${series}" role="img" aria-label="${name}: ${unit === 'kcal' ? fmtKcal(value) : fmt(value)} ${unit} per logged day">
         <div class="comparison-track" aria-hidden="true"><span style="width:${100*value/max}%"></span></div><span aria-hidden="true">${unit === 'kcal' ? fmtKcal(value) : fmt(value)} ${unit}</span>
       </div>`;
  $('#analytics-progress').innerHTML = `<p class="comparison-key"><span>Selected Period</span><span>Previous Period</span></p>`+
    keys.map((key,index)=>{
      const current = data.averages[key], previous = data.previous.averages[key];
      const change = data.changes[key];
      const matched = data.days.filter(day=>day.targets);
      const goalShare = matched.length
        ? Math.round(100*matched.reduce((sum,day)=>sum+day[key],0)/matched.reduce((sum,day)=>sum+day.targets[key],0))
        : null;
      const max = Math.max(current ?? 0, previous ?? 0, 1);
      const unit = index ? 'g' : 'kcal';
      return `<div class="comparison-row trend-${key}"><div class="comparison-title">
        <strong>${labels[index]}</strong>${change == null?'':`<span>${change>0?'+':''}${fmt(change)}%</span>`}</div>
        ${marks('Selected Period',current,max,unit,'selected')}
        ${marks('Previous Period',previous,max,unit,'previous')}
        ${goalShare == null?'':`<small>${goalShare}% of targets on comparable logged days</small>`}</div>`;
    }).join('');
}

if (new URLSearchParams(location.search).get('mobile') === '1') {
  $('#auth').hidden = true;
  $('#phone-preview').hidden = false;
  const frame = $('#phone-frame');
  const section = location.hash || '#dashboard';
  frame.src = location.pathname + section;
  $('#desktop-view').href = location.pathname + section;
  frame.addEventListener('load', () => {
    frame.contentWindow.addEventListener('hashchange', () => {
      const hash = frame.contentWindow.location.hash || '#dashboard';
      history.replaceState(null, '', location.pathname + location.search + hash);
      $('#desktop-view').href = location.pathname + hash;
    });
  });
} else {
  boot();
}

function showDiaryReceipt(entry, id) {
  toast('Meal saved.');
  const action = document.createElement('button');
  action.textContent = 'View in Food Diary';
  action.onclick = async () => {
    state.date = entry.date;
    location.hash = 'diary';
    await loadEntries();
    await route();
    const target = document.querySelector('[data-edit="' + id + '"]') ||
      document.querySelector('#diary-meals [data-add-meal="' + entry.meal + '"]');
    target?.scrollIntoView({block:'center'});
    $('#toast').classList.remove('show');
  };
  $('#toast').append(action);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 10000);
}
