// Fake extension APIs for test/harness.mjs. The background worker runs in the same page;
// storage lives in localStorage.
(() => {
  const KEY = 'l214-signer-test';
  const read = () => JSON.parse(localStorage.getItem(KEY) || '{}');
  const changed = [];
  const messages = [];
  const noop = { addListener() {} };
  window.chrome = {
    storage: {
      local: {
        async get(keys) {
          const all = read();
          return Object.fromEntries(keys.filter((k) => k in all).map((k) => [k, all[k]]));
        },
        async set(patch) {
          localStorage.setItem(KEY, JSON.stringify({ ...read(), ...patch }));
          const changes = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: structuredClone(v) }]));
          setTimeout(() => changed.forEach((fn) => fn(changes, 'local')));
        },
      },
      onChanged: { addListener: (fn) => changed.push(fn) },
    },
    runtime: {
      onMessage: { addListener: (fn) => messages.push(fn) },
      onInstalled: noop,
      onStartup: noop,
      sendMessage: (msg) => new Promise((resolve) => messages.forEach((fn) => fn(structuredClone(msg), {}, resolve))),
      getPlatformInfo: async () => ({}),
    },
    alarms: { get: async () => ({}), create() {}, clear: async () => true, onAlarm: noop },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = (url, opts = {}) => {
    url = String(url);
    if (url.startsWith('https://petition.l214.com/')) {
      return realFetch(`/fake-post?url=${encodeURIComponent(url)}`, { method: 'POST', body: opts.body, signal: opts.signal });
    }
    if (url.startsWith('https://www.l214.com/')) return realFetch(`/proxy?url=${encodeURIComponent(url)}`, { signal: opts.signal });
    return realFetch(url, opts);
  };
})();
