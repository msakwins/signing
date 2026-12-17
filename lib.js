// Shared by the popup, the background worker and the Node dry run.
// Regex parsing on purpose: the background service worker has no DOMParser.

export const LIST_URL = 'https://www.l214.com/agir/petitions-protection-animale/';
const ACTION_RE = /^https:\/\/petition\.l214\.com\/api\/petitions\/(\d+)\/signatures$/;

// Profile keys copied as-is into the form fields of the same name.
const TEXT_FIELDS = ['firstName', 'lastName', 'email', 'postalCode', 'city', 'phoneNumber'];
export const REQUIRED_PROFILE = ['firstName', 'lastName', 'email', 'postalCode', 'city', 'country'];

export function decode(s) {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&rsquo;|&#8217;/g, '’')
    .replace(/&laquo;/g, '«')
    .replace(/&raquo;/g, '»')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function attrs(tag) {
  const out = {};
  const body = tag.replace(/^<\w+/, '').replace(/\/?>$/, '');
  for (const m of body.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

// Open petitions, in the order L214 lists them.
export async function listPetitions(fetchFn = timedFetch) {
  const res = await fetchFn(LIST_URL);
  if (!res.ok) throw new Error(`Liste des pétitions : HTTP ${res.status}`);
  const html = await res.text();
  const start = html.search(/toujours en cours/i);
  const end = start >= 0 ? html.indexOf('</ul>', start) : -1;
  if (end < 0) throw new Error('Liste des pétitions introuvable sur la page L214');
  const seen = new Set();
  const out = [];
  for (const m of html.slice(start, end).matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const url = decode(m[1]).replace(/#.*$/, '').replace(/^http:/, 'https:');
    if (!url.startsWith('https://www.l214.com/') || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, title: decode(m[2]) });
  }
  return out;
}

// The petition form on a page, or null when the page has none.
export async function readForm(pageUrl, fetchFn = timedFetch) {
  const res = await fetchFn(pageUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  for (const m of html.matchAll(/<form\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const id = ACTION_RE.exec(a.action || '');
    if (!id) continue;
    const close = html.indexOf('</form>', m.index);
    const inner = html.slice(m.index, close < 0 ? undefined : close);
    const fields = [];
    for (const f of inner.matchAll(/<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>/gi)) {
      const tag = f[0].match(/^<\w+[^>]*>/)[0];
      const fa = attrs(tag);
      if (!fa.name) continue;
      const field = {
        name: fa.name,
        type: f[0].toLowerCase().startsWith('<select') ? 'select' : (fa.type || 'text').toLowerCase(),
        required: 'required' in fa,
        value: fa.value ?? '',
      };
      if (field.type === 'select') {
        field.options = [...f[0].matchAll(/<option\b[^>]*>/gi)].map((o) => attrs(o[0]).value).filter(Boolean);
      }
      fields.push(field);
    }
    return { id: Number(id[1]), action: a.action, fields };
  }
  return null;
}

// Form body for one person, or the list of required fields the profile cannot fill.
export function buildBody(form, profile) {
  const body = new URLSearchParams();
  const missing = [];
  for (const f of form.fields) {
    let value = '';
    if (f.type === 'hidden') value = f.value;
    else if (f.type === 'checkbox') value = f.name === 'newsletter' && profile.newsletter ? (f.value || 'on') : '';
    else if (TEXT_FIELDS.includes(f.name)) value = (profile[f.name] || '').trim();
    else if (f.name === 'country') {
      const code = (profile.country || '').toUpperCase();
      value = (f.options || []).find((o) => o.replace(/^_/, '').toUpperCase() === code) || '';
    }
    if (value) body.append(f.name, value);
    else if (f.required) missing.push(f.name);
  }
  return { body, missing };
}

// Gives up on a request the site leaves hanging.
export const timedFetch = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });

// Seconds between signatures.
export const PACE = 20;
const LIMITED = new Set([429, 503]);

// fetch that retries once, briefly, when the server says it is getting too many requests.
// A second refusal is returned as is: the caller pauses the whole run instead of insisting.
// opts.wait(seconds) does the waiting (the background worker keeps itself alive there).
async function politeFetch(url, init, { fetchFn = timedFetch, wait = (s) => sleep(s * 1000) } = {}) {
  const res = await fetchFn(url, init);
  if (!LIMITED.has(res.status)) return res;
  const header = Number(res.headers?.get?.('retry-after'));
  if (header > 60) return res;
  await wait(header > 0 ? header : 20);
  return fetchFn(url, init);
}

function retryAfter(res) {
  const s = Number(res.headers?.get?.('retry-after'));
  return s > 0 ? s : 0;
}

// Signs one petition, unless its id is in signedIds (two pages can share one petition).
// Never throws: returns { status, ... }. status 'limited' means the site asks to slow down.
export async function sign(pageUrl, profile, signedIds = new Set(), opts = {}) {
  let limited = null;
  const get = async (url) => {
    const res = await politeFetch(url, undefined, opts);
    if (LIMITED.has(res.status)) limited = res;
    return res;
  };
  try {
    const form = await readForm(pageUrl, get);
    if (!form) return { status: 'noform' };
    if (signedIds.has(form.id)) return { status: 'already', id: form.id };
    const { body, missing } = buildBody(form, profile);
    if (missing.length) return { status: 'missing', id: form.id, missing };
    const res = await politeFetch(form.action, { method: 'POST', body }, opts);
    if (res.ok) return { status: 'signed', id: form.id };
    if (LIMITED.has(res.status)) return { status: 'limited', retryAfter: retryAfter(res) };
    const text = (await res.text()).slice(0, 300);
    return { status: 'error', id: form.id, http: res.status, detail: text };
  } catch (e) {
    if (limited) return { status: 'limited', retryAfter: retryAfter(limited) };
    if (e.name === 'TimeoutError') return { status: 'error', detail: 'Le site n’a pas répondu.' };
    return { status: 'error', detail: String(e.message || e) };
  }
}

export function profileComplete(profile) {
  return !!profile && REQUIRED_PROFILE.every((k) => (profile[k] || '').trim());
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
