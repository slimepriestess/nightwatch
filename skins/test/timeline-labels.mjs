// Timeline labels (marginalia/Terra, 12/22): with given names a lane's label reads "Claude · main", wider than the
// fixed 44px column the timeline used to give it, so the strip's line ran through the text. runtime.js now measures
// the longest label and the skins size the column to fit (44px floor, ellipsis past a cap). This serves the built
// fixture over a local http server (so the page is "served" and a range click runs the real refresh swap; Sonnet's
// #118 probe), puts a long label on a strip, and checks in every themed skin that the label's laid-out width (a real
// span set in the label's own font, not the runtime's canvas sum) ends before the line starts.
// Run:  node --experimental-websocket skins/test/timeline-labels.mjs
// No viewer and no window: a throwaway headless profile (chrome.mjs) and a server on 127.0.0.1 that this test stops.
import { launchChrome } from './chrome.mjs';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SKINS = ['minimal', 'glass', 'amber', 'metal', 'concrete', 'steampunk', 'wired'];
const LONG = 'Claude · main';
const CAP = 140; // runtime.js's LABEL_CAP: the widest column; the label itself is clipped 6px short of it

// The fixture, with the first lane's label swapped for whatever LABEL holds when the page (or a refresh) asks.
let LABEL = 'fable';
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png' };
const escAttr = (t) => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/fixture.html';
  const f = join(ROOT, p);
  if (!f.startsWith(ROOT) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  let body = readFileSync(f);
  if (p === '/fixture.html') {
    const html = body.toString(), from = 'data-label="fable" data-mode="expanded"';
    if (!html.includes(from)) throw new Error('fixture no longer has the fable strip this test relabels');
    body = Buffer.from(html.replace(from, `data-label="${escAttr(LABEL)}" data-mode="expanded"`));
  }
  // Fonts arrive late, as they can on a cold start over a slow disk or link, so the first measure is made with the
  // fallback face and only a re-measure on font load puts the column right. Served at once, the race hid it.
  const answer = () => { res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-store' }); res.end(body); };
  if (/\.(woff2?|ttf|otf)$/.test(p)) setTimeout(answer, FONT_DELAY_MS); else answer();
});
const FONT_DELAY_MS = 600;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/fixture.html`;

const PORT = 9347;
const { ch } = launchChrome({ port: PORT });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tab;
for (let i = 0; i < 50 && !tab; i++) {
  try { tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json(); } catch { await sleep(200); }
}
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) return `THREW: ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`;
  return r.result?.result?.value;
};
await send('Page.enable'); await send('Runtime.enable');
await send('Network.enable'); await send('Network.setCacheDisabled', { cacheDisabled: true }); // a cold font load every boot
await send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 945, deviceScaleFactor: 1, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__errs=[];addEventListener('error',e=>__errs.push(e.message+' @'+e.lineno))` });
// Boot, then let fonts settle: a check made before then would miss a measure the font load should have corrected.
const go = async (url) => { await send('Page.navigate', { url }); await sleep(900); await ev(`document.fonts.ready.then(()=>new Promise(r=>setTimeout(r,300)))`); };
let pass = 0, fail = 0;
const verdict = (ok, name, got) => { ok ? pass++ : fail++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok ? '' : `\n    got ${JSON.stringify(got)}`}`); };
const check = async (name, expr, want) => { const got = await ev(expr); verdict(JSON.stringify(got) === JSON.stringify(want), name, `${JSON.stringify(got)} want ${JSON.stringify(want)}`); };
const pick = (group, value) => `(()=>{const r=document.querySelector('[name="${group}"][value="${value}"]');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}));return true})()`;
// The first expanded strip's label, laid out as text in the ::before's own font, clipped by its max-width; where the
// strip's line (its ::after) begins; and the column the runtime measured. Widths relative to the strip's left edge.
const geometry = `(()=>{const s=document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]');
  const b=getComputedStyle(s,'::before'), a=getComputedStyle(s,'::after');
  const t=document.createElement('span'); t.textContent=s.dataset.label;
  t.style.cssText='position:absolute;visibility:hidden;white-space:nowrap;left:0;top:0';
  for (const k of ['fontFamily','fontSize','fontWeight','fontStyle','letterSpacing','textTransform','fontStretch','fontVariant']) t.style[k]=b[k];
  s.append(t); const w=t.getBoundingClientRect().width; t.remove();
  const max=parseFloat(b.maxWidth); const shown=Number.isFinite(max)?Math.min(w,max):w;
  return {label:Math.ceil(shown), full:Math.ceil(w), line:Math.round(parseFloat(b.left)||0)+Math.round(parseFloat(a.left)),
    measured:getComputedStyle(s.closest('.nw-timeline')).getPropertyValue('--tl-label-measured').trim()}})()`;
// The label is shown whole and the line starts after it.
const fits = (g) => typeof g === 'object' && g.label === g.full && g.label + 2 <= g.line;
// ...and the column was measured with the font the label is set in now (the runtime adds 10px of slack).
const exact = (g) => fits(g) && Math.abs(parseFloat(g.measured) - (g.full + 10)) <= 1;

try {
  LABEL = 'fable';
  await go(`${BASE}?skin=minimal`);
  await ev(`localStorage.clear()`); await go(`${BASE}?skin=minimal`);
  await check('no boot errors', 'window.__errs', []);
  // Control: the fixture's own short labels keep the old 44px column, so nothing moves for a short-named house.
  await check('short labels keep the 44px column', `getComputedStyle(document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]')).paddingLeft`, '44px');

  // Boot with the long label, after fonts settle. Wired's label is a web font (DotGothic16): measured before it
  // loads, the column fits the fallback's width (Sonnet, #118: 123px where 104 is right) until something re-measures.
  LABEL = LONG;
  for (const skin of SKINS) { await go(`${BASE}?skin=${skin}`); const g = await ev(geometry); verdict(exact(g), `${skin}: at boot "${LONG}" ends before the line, in a column measured in its own font`, g); }

  // The refresh swap: short at load, long on the server, a range click fetches the page and swaps the timeline in.
  for (const skin of SKINS) {
    LABEL = 'fable'; await go(`${BASE}?skin=${skin}`);
    LABEL = LONG;
    await ev(`(()=>{const b=[...document.querySelectorAll('.nw-timeline [data-part="range"] [data-range]')].find(x=>x.getAttribute('aria-checked')!=='true');b.click();return b.dataset.range})()`);
    await sleep(1500);
    const g = await ev(geometry); verdict(fits(g), `${skin}: a label that changes on refresh refits the column`, g);
  }

  // A skin switch at runtime brings another label font: the column must refit without a reload (Sonnet, #118). The
  // pairs are ones whose labels differ by more than exact()'s 1px slack, both ways (planted, Sonnet measured
  // minimal -> metal 8px short and metal -> minimal 8px wide); minimal -> concrete differed by 1px and proved nothing.
  LABEL = LONG;
  for (const [from, to] of [['minimal', 'metal'], ['metal', 'minimal'], ['metal', 'steampunk'], ['glass', 'metal']]) {
    await go(`${BASE}?skin=${from}`); await ev(pick('skin', to)); await sleep(900);
    await ev(`document.fonts.ready.then(()=>new Promise(r=>setTimeout(r,300)))`);
    const g = await ev(geometry); verdict(exact(g), `switching ${from} -> ${to} refits the column to ${to}'s label`, g);
  }

  // A layout can set the label in another size (minimal: 11px in Vertical, 12px in Row). Boot in Vertical, measure
  // there, come back to Row: the column must fit Row's label.
  LABEL = LONG;
  await go(`${BASE}?skin=minimal`); await ev(pick('layout', 'column')); await sleep(300);
  await check("Vertical's strips keep no label padding", `getComputedStyle(document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]')).paddingLeft`, '0px');
  await ev(pick('skin', 'glass')); await sleep(500); await ev(pick('skin', 'minimal')); await sleep(700); // a re-measure while in Vertical
  await ev(pick('layout', 'row')); await sleep(400);
  { const g = await ev(geometry); verdict(exact(g), 'back in Row from Vertical, the label is measured in Row\'s size and shown whole', g); }

  // The node track starts where the line does: a node at t=0 sits on the line's start.
  await check('a node at the start of the range sits where the line starts', `(()=>{const s=document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]');const n=document.createElement('li');n.className='nw-node';n.style.setProperty('--t','0');s.append(n);const r=n.getBoundingClientRect(),sr=s.getBoundingClientRect();n.remove();return Math.abs((r.left+r.width/2-sr.left)-parseFloat(getComputedStyle(s,'::after').left))<=1})()`, true);

  // Past the cap the column stops at 140px and the label is cut with an ellipsis, 6px short of the line.
  LABEL = 'An extremely long persona name · and its lane';
  await go(`${BASE}?skin=minimal`);
  { const g = await ev(geometry); verdict(typeof g === 'object' && g.measured === `${CAP}px` && g.label === CAP - 6 && g.label < g.full && g.label + 2 <= g.line, `a label past the cap: column ${CAP}px, label cut at ${CAP - 6}px`, g); }
} finally {
  ws.close(); ch.kill(); server.close();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
