// chrome.storage.local layout:
//   profile   { firstName, lastName, email, postalCode, city, country, phoneNumber, newsletter }
//   signed    { [petitionId]: { url, title, at } }
//   done      [url]   pages whose petition is signed (several pages can share one petition)
//   skipped   [url]   unticked by the person; never signed automatically
//   seen      [url]   already shown or handled; the daily run only looks at the others
//   auto      bool    daily run on/off
//   lastRun   { at, signed: [title] }   last daily run, shown once in the popup
//   job       { running, auto, pauses, pausedUntil, items: [{ url, title, status, detail? }] }
//             current or last signing run. status: queued | working | ok | already | noform | ko
//             pausedUntil: the site said "too many requests"; an alarm resumes the run then

const DEFAULTS = { profile: null, signed: {}, done: [], skipped: [], seen: [], auto: false, lastRun: null, job: null };

export async function load() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

export function save(patch) {
  return chrome.storage.local.set(patch);
}

export function signedIdSet(state) {
  return new Set(Object.keys(state.signed).map(Number));
}
