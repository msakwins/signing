// Runs on l214.com: when the person signs a petition on the website itself,
// tell the extension so it stops offering that petition.
document.addEventListener('submit', (e) => {
  const action = e.target?.action || '';
  const m = /^https:\/\/petition\.l214\.com\/api\/petitions\/(\d+)\/signatures/.exec(action);
  if (!m) return;
  chrome.runtime.sendMessage({
    type: 'signed-on-site',
    id: Number(m[1]),
    url: location.origin + location.pathname,
    title: document.title.replace(/\s*\|\s*L214\s*$/, ''),
  });
}, true);
