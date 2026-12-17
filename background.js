import { listPetitions, sign, profileComplete, sleep, PACE } from './lib.js';
import { load, save, signedIdSet } from './store.js';

const DAILY = 'daily-check';
const RESUME = 'resume';
let running = false;
let stopRequested = false;

async function ensureAlarm() {
  if (!(await chrome.alarms.get(DAILY))) {
    chrome.alarms.create(DAILY, { delayInMinutes: 1, periodInMinutes: 24 * 60 });
  }
}
chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === DAILY) await runDaily();
  if (alarm.name === RESUME) {
    const { job } = await load();
    if (job?.pausedUntil) await runJob({ ...job, pausedUntil: null });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === 'sign') {
    load().then(({ job }) => {
      const free = !running && !job?.pausedUntil;
      reply({ started: free });
      if (free) runJob(newJob(msg.items, false));
    });
    return true; // reply is async
  }
  if (msg?.type === 'status') reply({ running });
  if (msg?.type === 'signed-on-site') {
    load().then((state) => {
      const signed = { ...state.signed, [msg.id]: { url: msg.url, title: msg.title, at: Date.now() } };
      save({
        signed,
        done: [...new Set([...state.done, msg.url])],
        seen: [...new Set([...state.seen, msg.url])],
      });
    });
  }
  if (msg?.type === 'stop') {
    stopRequested = running;
    chrome.alarms.clear(RESUME);
    load().then(({ job }) => {
      if (job && !running) save({ job: { ...job, running: false, pausedUntil: null } });
    });
    reply({ ok: true });
  }
});

function newJob(items, auto) {
  return { running: true, auto, pauses: 0, pausedUntil: null, items: items.map(({ url, title }) => ({ url, title, status: 'queued' })) };
}

// Chrome stops an idle service worker after ~30 s; an extension API call resets that.
async function wait(secs) {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end && !stopRequested) {
    await sleep(Math.min(20_000, end - Date.now()));
    await chrome.runtime.getPlatformInfo();
  }
}

// Signs the job's queued items one by one, slowly, saving progress after each.
// When the site keeps refusing (429), the job pauses and an alarm resumes it later.
async function runJob(job) {
  if (running) return null;
  running = true;
  stopRequested = false;
  try {
    const state = await load();
    const ids = signedIdSet(state);
    const signed = { ...state.signed };
    const done = new Set(state.done);
    const skipped = new Set(state.skipped);
    const seen = new Set(state.seen);
    job.running = true;
    await save({ job });

    for (const item of job.items) {
      if (item.status !== 'queued') continue;
      if (stopRequested) break;
      item.status = 'working';
      await save({ job });
      const r = await sign(item.url, state.profile, ids, { wait });

      if (r.status === 'limited' && stopRequested) {
        item.status = 'queued';
        break;
      }
      if (r.status === 'limited') {
        item.status = 'queued';
        job.pauses += 1;
        const mins = Math.min(15 * 2 ** (job.pauses - 1), 120);
        job.pausedUntil = Date.now() + Math.max(mins * 60, r.retryAfter) * 1000;
        chrome.alarms.create(RESUME, { when: job.pausedUntil });
        break;
      }
      if (r.status === 'signed' || r.status === 'already') {
        if (r.status === 'signed') {
          ids.add(r.id);
          signed[r.id] = { url: item.url, title: item.title, at: Date.now() };
          job.pauses = 0;
        }
        done.add(item.url);
        item.status = r.status === 'signed' ? 'ok' : 'already';
      } else if (r.status === 'noform') {
        skipped.add(item.url); // nothing to sign there: stop offering it
        item.status = 'noform';
      } else {
        item.status = 'ko';
        item.detail = r.status === 'missing'
          ? `Cette pétition demande aussi : ${r.missing.join(', ')}`
          : r.http ? `Refusée par le site (HTTP ${r.http}). ${r.detail || ''}`.trim()
          : r.detail || 'Erreur inconnue';
      }
      if (item.status !== 'ko') seen.add(item.url); // failures are retried by the next daily run
      await save({ job, signed, done: [...done], skipped: [...skipped], seen: [...seen] });
      const more = job.items.some((it) => it.status === 'queued');
      if (more && (r.status === 'signed' || r.status === 'error')) await wait(PACE);
    }

    job.running = false;
    for (const it of job.items) if (it.status === 'working') it.status = 'queued';
    const finished = !job.pausedUntil && !job.items.some((it) => it.status === 'queued');
    const patch = { job };
    if (finished && job.auto) {
      const ok = job.items.filter((it) => it.status === 'ok');
      patch.lastRun = { at: Date.now(), signed: ok.map((it) => it.title) };
      if (ok.length) {
        chrome.action.setBadgeBackgroundColor({ color: '#ff6028' });
        chrome.action.setBadgeText({ text: String(ok.length) });
      }
    }
    await save(patch);
    return job;
  } finally {
    running = false;
    stopRequested = false;
  }
}

// Signs petitions that appeared since the person last saw the list.
async function runDaily() {
  const state = await load();
  if (!state.auto || running || state.job?.pausedUntil || !profileComplete(state.profile)) return;
  const list = await listPetitions().catch(() => null);
  if (!list) return;
  const fresh = list.filter((p) => !state.seen.includes(p.url) && !state.skipped.includes(p.url));
  if (fresh.length) await runJob(newJob(fresh, true));
}
