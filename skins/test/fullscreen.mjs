// Fullscreen (nightwatch#106): drives the built fixture in headless Chrome and reads back what runtime.js did.
// Fullscreen is Vertical filling the screen: choosing it sets data-layout="column" and data-full="true", the app
// fills the canvas, it can't be dragged, the personas share the room by agent count, and a skin that arranges
// itself (Moonlamp) shows Horizontal without forgetting the choice. Run:
//   node --experimental-websocket skins/test/fullscreen.mjs [a served viewer's URL, for the reload checks]
// No viewer and no window: a file:// page in a throwaway headless profile (chrome.mjs).
import { launchChrome } from './chrome.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = `file://${join(HERE, '..', 'fixture.html')}`;
const PORT = 9341;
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
await send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 945, deviceScaleFactor: 1, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__errs=[];addEventListener('error',e=>__errs.push(e.message+' @'+e.lineno));` });
const go = async (url) => { await send('Page.navigate', { url }); await sleep(1200); };
let pass = 0, fail = 0;
const check = async (name, expr, want) => {
  const got = await ev(expr);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok ? '' : `\n    got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};
const pick = (group, value) => `(()=>{const r=document.querySelector('[name="${group}"][value="${value}"]');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}));return true})()`;
const app = `document.querySelector('.nw-app')`;

try {
  await go(`${PAGE}?skin=minimal`);
  await ev(`localStorage.clear()`); await go(`${PAGE}?skin=minimal`);
  await check('no boot errors', 'window.__errs', []);
  await check('View offers Fullscreen beside the other three', `[...document.querySelectorAll('[name="layout"]')].map(r=>r.value)`, ['row', 'column', 'stack', 'full']);

  await ev(pick('layout', 'full')); await sleep(300);
  await check('Fullscreen is Vertical with the full flag', `[${app}.dataset.layout, ${app}.dataset.full]`, ['column', 'true']);
  await check('the app fills the canvas, 12px in', `(()=>{const r=${app}.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(innerWidth-r.right),Math.round(innerHeight-r.bottom)]})()`, [12, 12, 12, 12]);
  await check('the head does not start a drag', `(()=>{const h=document.querySelector('.nw-app > .nw-head');const r=h.getBoundingClientRect();h.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,pointerId:1,clientX:r.left+200,clientY:r.top+10}));const d='dragging' in h.dataset;h.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,pointerId:1}));return d})()`, false);
  await check('the personas share the room by agent count (Weft, three agents, about three times Lark, one)', `(()=>{const [w,l]=[...document.querySelectorAll('.nw-persona')].map(p=>p.getBoundingClientRect().width);return w>2.5*l})()`, true);
  await check("a persona's agents sit side by side when there's room", `(()=>{const t=[...document.querySelector('.nw-persona').querySelectorAll(':scope > .nw-lane:not(.nw-add)')].map(l=>Math.round(l.getBoundingClientRect().top));return t.length>1&&t[0]===t[1]})()`, true);
  await check('the personas reach the right edge of the app', `(()=>{const a=${app}.getBoundingClientRect(),l=document.querySelector('.nw-app > .nw-lanes').getBoundingClientRect();return Math.abs(a.right-l.right)<=12})()`, true);

  await ev(pick('skin', 'wacky')); await sleep(800);
  await check('Moonlamp (arranges itself) shows Horizontal, without the flag', `[${app}.dataset.layout, ${app}.dataset.full ?? null]`, ['row', null]);
  await check('...and hides Fullscreen and Vertical in View', `['column','full'].map(v=>!document.querySelector('.nw-head [data-view="layout"][data-value="'+v+'"]').closest('li').hidden)`, [false, false]);
  await ev(pick('skin', 'glass')); await sleep(800);
  await check('back on a skin that has it, Fullscreen returns', `[${app}.dataset.layout, ${app}.dataset.full]`, ['column', 'true']);

  await ev(pick('layout', 'row')); await sleep(300);
  await check('Horizontal clears the flag', `[${app}.dataset.layout, ${app}.dataset.full ?? null]`, ['row', null]);
  await ev(pick('layout', 'column')); await sleep(300);
  await check('Vertical is Vertical, not Fullscreen', `[${app}.dataset.layout, ${app}.dataset.full ?? null]`, ['column', null]);
  // A reload restoring Fullscreen needs a served page (the runtime stores nothing on file://): with a viewer's URL as
  // the argument, the choice is made there and the page reloaded.
  if (process.argv[2]) {
    await go(process.argv[2]); await ev(pick('layout', 'full')); await sleep(400);
    await check('served: the choice is stored as Fullscreen', `JSON.parse(localStorage.getItem('nightwatch.view.v1')).view.layout`, 'full');
    await go(process.argv[2]);
    await check('served: after a reload, Fullscreen comes back with its flag', `[${app}.dataset.layout, ${app}.dataset.full]`, ['column', 'true']);
    await ev(pick('layout', 'row')); await sleep(300);
  }
} finally {
  ws.close(); ch.kill();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
