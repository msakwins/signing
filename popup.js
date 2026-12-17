import { listPetitions, profileComplete, sleep } from './lib.js';
import { load, save } from './store.js';

const $ = (id) => document.getElementById(id);
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const hhmm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });

let state;
let petitions = [];
let tab = 'todo';
const ticks = new Map(); // url → ticked, for this popup session

init();

async function init() {
  chrome.action.setBadgeText({ text: '' });
  state = await load();
  fillProfileForm(state.profile || {});
  $('auto').checked = state.auto;

  // A job left "running" by a worker Chrome has since stopped is over.
  if (state.job?.running) {
    const status = await chrome.runtime.sendMessage({ type: 'status' }).catch(() => null);
    if (!status?.running) {
      state.job.running = false;
      for (const it of state.job.items) if (it.status === 'working') it.status = 'queued';
      await save({ job: state.job });
    }
  }

  showList();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const [k, { newValue }] of Object.entries(changes)) state[k] = newValue;
  if (petitions.length && !$('petitions').hidden) render();
});

const activeJob = () => (state.job && (state.job.running || state.job.pausedUntil) ? state.job : null);

// ---- profile ----

function fillProfileForm(profile) {
  for (const el of $('profile').elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') el.checked = !!profile[el.name];
    else if (profile[el.name]) el.value = profile[el.name];
  }
}

function showProfile() {
  $('profile').hidden = false;
  $('petitions').hidden = true;
  $('edit-profile').hidden = true;
}

$('edit-profile').addEventListener('click', () => { if (!activeJob()) showProfile(); });
$('back').addEventListener('click', () => showList());

$('profile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const profile = {};
  for (const el of e.target.elements) {
    if (!el.name) continue;
    profile[el.name] = el.type === 'checkbox' ? el.checked : el.value.trim();
  }
  state.profile = profile;
  await save({ profile });
  showList();
});

// ---- petitions ----

async function showList() {
  $('profile').hidden = true;
  $('petitions').hidden = false;
  $('edit-profile').hidden = false;

  if (state.lastRun?.signed?.length) {
    const n = state.lastRun.signed.length;
    $('last-run').textContent = `${plural(n, 'nouvelle pétition signée', 'nouvelles pétitions signées')} automatiquement`;
    $('last-run').title = state.lastRun.signed.join('\n');
    $('last-run').hidden = false;
    await save({ lastRun: null });
  }

  if (!petitions.length) {
    $('summary').textContent = 'Chargement…';
    try {
      petitions = await listPetitions();
    } catch (e) {
      $('summary').textContent = '';
      showError(`Impossible de lire la liste des pétitions. ${e.message}`);
      $('sign').disabled = true;
      return;
    }
    // Everything shown here is the person's call; the daily run only handles later ones.
    state.seen = [...new Set([...state.seen, ...petitions.map((p) => p.url)])];
    await save({ seen: state.seen });
  }
  render();
}

function render() {
  const done = new Set(state.done);
  const todo = petitions.filter((p) => !done.has(p.url));
  const signedList = petitions.filter((p) => done.has(p.url));
  const job = activeJob();
  const jobItems = new Map(state.job ? state.job.items.map((it) => [it.url, it]) : []);

  $('summary').textContent = `${signedList.length} / ${petitions.length} signées`;
  $('total-bar').hidden = false;
  $('total-bar').firstElementChild.style.width = `${(100 * signedList.length) / (petitions.length || 1)}%`;
  $('count-todo').textContent = todo.length;
  $('count-done').textContent = signedList.length;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));

  // run banner
  $('banner').hidden = !job;
  if (!job) $('stop').disabled = false;
  if (job && !$('stop').disabled) {
    const total = job.items.length;
    const finished = job.items.filter((it) => !['queued', 'working'].includes(it.status)).length;
    $('banner').classList.toggle('paused', !!job.pausedUntil);
    $('banner-text').textContent = job.pausedUntil
      ? `Pause demandée par le site · reprise à ${hhmm(job.pausedUntil)}`
      : `Signature en cours · ${finished} / ${total}`;
    $('banner').querySelector('.bar > span').style.width = `${(100 * finished) / total}%`;
  }

  // list
  const list = $('list');
  const scroll = list.scrollTop;
  list.replaceChildren();
  const rows = tab === 'todo' ? todo : signedList;
  for (const p of rows) list.append(tab === 'todo' ? todoRow(p, jobItems.get(p.url), job) : doneRow(p));
  list.scrollTop = scroll;
  list.hidden = !rows.length;
  $('empty').hidden = !!rows.length;
  $('empty').textContent = tab === 'todo' ? 'Toutes les pétitions en cours sont signées.' : 'Aucune pétition signée pour l’instant.';

  // tick all
  $('toolbar').hidden = tab !== 'todo' || !todo.length || !!job;
  const boxes = [...list.querySelectorAll('input[type=checkbox]')];
  $('all').checked = boxes.length > 0 && boxes.every((b) => b.checked);

  updateFooter();
}

function isTicked(url) {
  return ticks.get(url) ?? !state.skipped.includes(url);
}

function todoRow(p, item, job) {
  const li = document.createElement('li');
  li.dataset.url = p.url;
  const inRun = job && item && ['queued', 'working'].includes(item.status);

  if (inRun) {
    const mark = span('state', item.status === 'working' ? '●' : '·');
    mark.title = item.status === 'working' ? 'Signature en cours' : 'En attente';
    li.classList.add(item.status);
    li.append(mark);
  } else {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = isTicked(p.url);
    box.disabled = !!job;
    box.addEventListener('change', () => { ticks.set(p.url, box.checked); render(); });
    li.append(box);
  }

  li.append(link(p));

  if (!job && item?.status === 'ko') {
    li.classList.add('ko');
    const mark = span('state', '✗');
    mark.title = item.detail || 'Non signée';
    li.append(mark);
  } else if (!job && item?.status === 'noform') {
    const mark = span('state', '—');
    mark.title = 'Pas de formulaire sur cette page : ouvrir la page pour signer';
    li.append(mark);
  }

  return li;
}

function doneRow(p) {
  const li = document.createElement('li');
  li.classList.add('ok');
  const mark = span('state', '✓');
  li.append(mark, link(p));
  const entry = Object.values(state.signed).find((s) => s.url === p.url);
  if (entry) li.append(span('when', day(entry.at)));
  li.append(rowAction('Retirer', 'Remettre dans « À signer »', async () => {
    state.done = state.done.filter((u) => u !== p.url);
    const signed = Object.fromEntries(Object.entries(state.signed).filter(([, s]) => s.url !== p.url));
    state.signed = signed;
    await save({ done: state.done, signed });
  }));
  return li;
}

function span(cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function link(p) {
  const a = document.createElement('a');
  a.href = p.url;
  a.target = '_blank';
  a.textContent = p.title;
  a.title = p.title;
  return a;
}

function rowAction(text, title, onClick) {
  const b = document.createElement('button');
  b.className = 'row-action';
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function chosenTodo() {
  const done = new Set(state.done);
  return petitions.filter((p) => !done.has(p.url) && isTicked(p.url));
}

function updateFooter() {
  const job = activeJob();
  const n = chosenTodo().length;
  const ready = profileComplete(state.profile);
  $('sign').textContent = job ? 'Signature en cours…'
    : !n ? 'Aucune pétition cochée'
    : ready ? `Signer ${plural(n, 'pétition', 'pétitions')}`
    : 'Renseigner mes coordonnées';
  $('sign').disabled = !!job || !n;
  $('mark-done').disabled = !!job || !n;
  $('mark-done').hidden = tab !== 'todo';

  const last = !job && state.job ? state.job.items.filter((it) => it.status === 'ko').length : 0;
  showError(last ? `${plural(last, 'pétition non signée', 'pétitions non signées')} · détail au survol de ✗` : '');
}

function showError(text) {
  $('error').textContent = text;
  $('error').hidden = !text;
}

document.querySelectorAll('.tabs button').forEach((b) =>
  b.addEventListener('click', () => { tab = b.dataset.tab; $('list').scrollTop = 0; render(); }));

$('all').addEventListener('change', (e) => {
  const done = new Set(state.done);
  for (const p of petitions) if (!done.has(p.url)) ticks.set(p.url, e.target.checked);
  render();
});

$('mark-done').addEventListener('click', async () => {
  const chosen = chosenTodo().map((p) => p.url);
  for (const u of chosen) ticks.delete(u);
  state.done = [...new Set([...state.done, ...chosen])];
  await save({ done: state.done });
  render();
});

$('sign').addEventListener('click', async () => {
  if (!profileComplete(state.profile)) return showProfile();
  const done = new Set(state.done);
  const todo = petitions.filter((p) => !done.has(p.url));
  const chosen = todo.filter((p) => isTicked(p.url));
  if (!chosen.length) return;

  // Unticked rows stay unticked next time, and the daily run leaves them alone.
  const chosenSet = new Set(chosen.map((p) => p.url));
  const unticked = todo.filter((p) => !chosenSet.has(p.url)).map((p) => p.url);
  state.skipped = [...new Set([...state.skipped.filter((u) => !chosenSet.has(u)), ...unticked])];
  await save({ skipped: state.skipped });

  const res = await chrome.runtime.sendMessage({ type: 'sign', items: chosen });
  if (!res?.started) showError('Une signature est déjà en cours.');
});

$('stop').addEventListener('click', async () => {
  $('banner-text').textContent = 'Arrêt…';
  $('stop').disabled = true;
  await Promise.race([chrome.runtime.sendMessage({ type: 'stop' }).catch(() => {}), sleep(3000)]);
  await sleep(3000);
  // The worker has not wrapped up (stuck request, old version still loaded): end the run here.
  if (activeJob()) {
    chrome.alarms.clear('resume');
    const job = { ...state.job, running: false, pausedUntil: null };
    for (const it of job.items) if (it.status === 'working') it.status = 'queued';
    state.job = job;
    await save({ job });
    $('stop').disabled = false;
    render();
  }
});

$('auto').addEventListener('change', (e) => save({ auto: e.target.checked }));
