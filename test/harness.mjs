// Serves popup.html outside Chrome for testing. GETs to l214.com are proxied;
// signature POSTs are intercepted, logged and answered 200 — nothing reaches L214.
// node test/harness.mjs  →  http://127.0.0.1:8214/popup.html
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const shim = '<script src="/test/shim.js"></script>\n  <script type="module" src="/background.js"></script>';
let posts = 0;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/proxy') {
      const target = url.searchParams.get('url');
      if (!/^https:\/\/www\.l214\.com\//.test(target)) throw new Error('blocked');
      const r = await fetch(target);
      res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(await r.text());
    }
    if (url.pathname === '/fake-post') {
      let body = '';
      for await (const c of req) body += c;
      if (process.env.HANG) return; // never answers
      // Every third POST is refused once, like L214's rate limit; BLOCK=1 refuses all of them.
      if (process.env.BLOCK || ++posts % 3 === 2) {
        console.log(`429 for ${url.searchParams.get('url')}`);
        res.writeHead(429, { 'retry-after': '3' });
        return res.end('Too Many Requests');
      }
      console.log(`INTERCEPTED POST ${url.searchParams.get('url')}\n  ${body}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    const file = normalize(join(root, url.pathname));
    if (!file.startsWith(root)) throw new Error('blocked');
    let data = await readFile(file);
    if (url.pathname === '/popup.html') data = data.toString().replace('<link', `${shim}\n  <link`);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    res.writeHead(404);
    res.end(String(e.message));
  }
}).listen(8214, '127.0.0.1', () => console.log('http://127.0.0.1:8214/popup.html'));
