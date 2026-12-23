// Makes the team page's two share images (zone count, and zone count + unit list) and posts them to Telegram.
// Secrets come only from GitHub Actions secrets. Nothing secret is printed.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const { TEAM_KEY, TG_TOKEN, TG_CHAT, GITHUB_EVENT_NAME } = process.env;
let chat = TG_CHAT;
const EVERY = Math.max(1, parseInt(process.env.REPORT_EVERY_HOURS || '1', 10) || 1);
const HOURS = (process.env.REPORT_HOURS_IST || '0-23').trim();

if (!TEAM_KEY || !TG_TOKEN || !TG_CHAT) { console.log('Secrets are not set yet, so nothing was posted.'); process.exit(0); }

const istHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
if (GITHUB_EVENT_NAME === 'schedule') {
  const m = HOURS.match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
  const from = m ? +m[1] : 0, to = m ? +m[2] : 23;
  const inWindow = from <= to ? (istHour >= from && istHour <= to) : (istHour >= from || istHour <= to);
  if (!inWindow || (istHour - from + 24) % EVERY !== 0) { console.log(`Not a posting hour (${istHour}:00 IST).`); process.exit(0); }
}

const root = process.cwd();
const types = { '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const srv = http.createServer((q, r) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || p.includes('/.')) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
});

let code = 0, browser;
try {
  await new Promise(r => srv.listen(8123, '127.0.0.1', r));
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 400, height: 900 } });
  try { await page.goto('http://127.0.0.1:8123/team-sqnnrjwjz7ly/#' + TEAM_KEY, { timeout: 60000 }); }
  catch { throw new Error('The team page did not open.'); }
  try { await page.waitForFunction(() => window.__ismReady && window.__ismReady(), null, { timeout: 90000 }); }
  catch { throw new Error('The live numbers did not load from the Sheet, so nothing was posted.'); }
  const res = await page.evaluate(() => window.__ismShots());
  const z = res.z || [], u = res.u || [];
  if (z.length !== 1 || !u.length || [...z, ...u].some(f => !f.b64 || f.b64.length < 20000)) throw new Error('The images came out empty, so nothing was posted.');

  const when = new Date(res.at || Date.now()).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  const caption = `ISM Jilla Sammelanam registrations\n${res.total.regs} registrations · ${res.total.people} people coming\nAs of ${when}`;
  const files = [...z, ...u];
  let moved = false;
  const build = (part, i) => {
    const fd = new FormData();
    fd.append('chat_id', chat);
    if (part.length === 1) {
      fd.append('photo', new Blob([Buffer.from(part[0].b64, 'base64')], { type: 'image/png' }), part[0].name);
      if (i === 0) fd.append('caption', caption);
    } else {
      fd.append('media', JSON.stringify(part.map((f, j) => ({ type: 'photo', media: 'attach://p' + j, ...(i === 0 && j === 0 ? { caption } : {}) }))));
      part.forEach((f, j) => fd.append('p' + j, new Blob([Buffer.from(f.b64, 'base64')], { type: 'image/png' }), f.name));
    }
    return fd;
  };
  for (let i = 0; i < files.length; i += 10) {
    const part = files.slice(i, i + 10);
    let resp, json = {};
    for (let attempt = 0; attempt < 2; attempt++) {
      try { resp = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${part.length === 1 ? 'sendPhoto' : 'sendMediaGroup'}`, { method: 'POST', body: build(part, i) }); json = await resp.json().catch(() => ({})); }
      catch { throw new Error('Could not reach Telegram.'); }
      const to = json && json.parameters && json.parameters.migrate_to_chat_id;
      if (!json.ok && to && !moved) { chat = String(to); moved = true; continue; } // group became a supergroup: resend to its new ID
      break;
    }
    if (!resp.ok || !json.ok) throw new Error('Telegram refused the images: ' + String(json.description || resp.status).replace(/bot\d+:[\w-]+/g, 'bot***'));
  }
  if (moved) console.log('The Telegram group has a new ID (it became a supergroup), so the images went there. Updating the TG_CHAT secret to the new ID will save a retry each run.');
  console.log(`Posted ${files.length} image(s) to Telegram.`); // no figures in public logs
} catch (e) {
  console.error(String(e && e.message || 'Failed.').split(TEAM_KEY).join('***').split(TG_TOKEN).join('***').split(String(chat)).join('***').split(String(TG_CHAT)).join('***'));
  code = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  srv.close();
}
process.exit(code);
