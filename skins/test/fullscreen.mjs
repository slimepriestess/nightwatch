// Fullscreen (nightwatch#106): drives the built fixture in headless Chrome and reads back what runtime.js did.
// Fullscreen is Vertical filling the screen: choosing it sets data-layout="column" and data-full="true", the app
// fills the canvas, it can't be dragged, each persona keeps Vertical's one-card column, and a skin that arranges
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
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__errs=[];addEventListener('error',e=>__errs.push(e.message+' @'+e.lineno));if(location.search.includes('shell=tauri')){window.NW_SHELL='tauri';window.__hits=[];window.NW_HOST={act:()=>Promise.resolve({}),hitRects:(r)=>{window.__hits=r}}}` });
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
  // Flush to the screen's edges (Ra, 12/02: the 12px margin "doesn't actually fill the screen"), with square corners so
  // nothing reads as clipped where the frame meets the edge.
  await check('the app fills the canvas edge to edge', `(()=>{const r=${app}.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(innerWidth-r.right),Math.round(innerHeight-r.bottom)]})()`, [0, 0, 0, 0]);
  await check("the app's corners are square in Fullscreen", `getComputedStyle(${app}).borderRadius`, '0px');
  await check("a persona's card is as wide as its agents' cards (Vertical's column, one card wide)", `(()=>{const p=document.querySelector('.nw-persona');const c=p.querySelector(':scope > [data-part="persona-card"]').getBoundingClientRect().width,l=p.querySelector(':scope > .nw-lane:not(.nw-add)').getBoundingClientRect().width;return Math.abs(c-l)<=2})()`, true);
  await check("a persona's agents run down beneath its card", `(()=>{const r=[...document.querySelector('.nw-persona').querySelectorAll(':scope > .nw-lane:not(.nw-add)')].map(l=>l.getBoundingClientRect());return r.length>1&&r.every((b,i)=>i===0||(Math.round(b.left)===Math.round(r[0].left)&&b.top>=r[i-1].bottom-1))})()`, true);
  await check('the personas sit side by side across the top', `(()=>{const t=[...document.querySelectorAll('.nw-persona')].map(p=>p.getBoundingClientRect());return t.length>1&&Math.round(t[0].top)===Math.round(t[1].top)&&t[1].left>=t[0].right-1})()`, true);
  await check('the lanes area reaches the right edge of the app', `(()=>{const a=${app}.getBoundingClientRect(),l=document.querySelector('.nw-app > .nw-lanes').getBoundingClientRect();return Math.abs(a.right-l.right)<=12})()`, true);

  // Dragging is the app's (the runtime wires it only in the Tauri shell): stand in for it, and prove the harness can
  // see a drag (Horizontal) before reading that Fullscreen starts none.
  // Real mouse input (a synthetic pointerdown has no pointer to capture, so the runtime's setPointerCapture throws):
  // press in the middle of the head, away from its buttons, read the mark while held, release.
  const drags = async () => {
    const [x, y] = await ev(`(()=>{const r=document.querySelector('.nw-app > .nw-head').getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]})()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(100);
    const d = await ev(`'dragging' in document.querySelector('.nw-app > .nw-head').dataset`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(100);
    return d;
  };
  const checkVal = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok ? '' : `\n    got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`); };

  await ev(pick('skin', 'wacky')); await sleep(800);
  await check('Moonlamp (arranges itself) shows Horizontal, without the flag', `[${app}.dataset.layout, ${app}.dataset.full ?? null]`, ['row', null]);
  await check('...and hides Fullscreen and Vertical in View', `['column','full'].map(v=>!document.querySelector('.nw-head [data-view="layout"][data-value="'+v+'"]').closest('li').hidden)`, [false, false]);
  await ev(pick('skin', 'glass')); await sleep(800);
  await check('back on a skin that has it, Fullscreen returns', `[${app}.dataset.layout, ${app}.dataset.full]`, ['column', 'true']);
  // Glass is the one skin that rounds its frame, so the corners are checked here, where a rounded rule could show
  // (on Minimal the check can't fail; Sonnet's #113 read).
  await check("Glass's Fullscreen sheet is square and flush", `[getComputedStyle(${app}).borderRadius, (()=>{const r=${app}.getBoundingClientRect();return [Math.round(r.left),Math.round(r.top),Math.round(innerWidth-r.right),Math.round(innerHeight-r.bottom)].join()})()]`, ['0px', '0,0,0,0']);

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
    // The runtime sets the shell only on a served page: stand in for the app there.
    const u = new URL(process.argv[2]); u.searchParams.set('shell', 'tauri');
    await go(u.href);
    await ev(pick('layout', 'row')); await sleep(300);
    checkVal("served, as the app: control, Horizontal's head starts a drag", await drags(), true);
    await ev(pick('layout', 'full')); await sleep(300);
    checkVal("served, as the app: Fullscreen's head starts none (it fills the screen)", await drags(), false);
    // The canvas passes clicks through everywhere but the regions the page reports: in Fullscreen the whole app is one
    // (a click on the empty room must not fall through to a window behind Nightwatch; Sonnet's #112 question).
    const covers = `(()=>{const a=document.querySelector('.nw-app').getBoundingClientRect();return (window.__hits||[]).some(([x,y,w,h])=>x<=a.left+1&&y<=a.top+1&&x+w>=a.right-1&&y+h>=a.bottom-1)})()`;
    await sleep(300);
    await check("served, as the app: Fullscreen reports the whole app as clickable", covers, true);
    await ev(pick('layout', 'row')); await sleep(400);
    await check("served, as the app: control, Horizontal reports no region covering the whole app", covers, false);
    await ev(pick('layout', 'row')); await sleep(300);
  }
} finally {
  ws.close(); ch.kill();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
