// Timeline labels (marginalia/Terra, 12/22): with given names a lane's label reads "Claude · main", wider than the
// fixed 44px column the timeline used to give it, so the strip's line ran through the text. runtime.js now measures
// the longest label and the skins size the column to fit (44px floor, ellipsis past a cap). This drives the built
// fixture in headless Chrome, puts a long label on a strip, and checks in every themed skin that the label's laid-out
// width (a real span set in the label's own font, not the runtime's canvas sum) ends before the line starts.
// Run:  node --experimental-websocket skins/test/timeline-labels.mjs
// No viewer and no window: a file:// page in a throwaway headless profile (chrome.mjs).
import { launchChrome } from './chrome.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = `file://${join(HERE, '..', 'fixture.html')}`;
const PORT = 9347;
const SKINS = ['minimal', 'glass', 'amber', 'metal', 'concrete', 'steampunk', 'wired'];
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
await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__errs=[];addEventListener('error',e=>__errs.push(e.message+' @'+e.lineno))` });
const go = async (url) => { await send('Page.navigate', { url }); await sleep(1200); };
let pass = 0, fail = 0;
const check = async (name, expr, want) => {
  const got = await ev(expr);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${ok ? '' : `\n    got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
};
const pick = (group, value) => `(()=>{const r=document.querySelector('[name="${group}"][value="${value}"]');r.checked=true;r.dispatchEvent(new Event('change',{bubbles:true}));return true})()`;
// The first expanded strip's label, laid out as text in the ::before's own font, clipped by its max-width; and where
// the strip's line (its ::after) begins. Both relative to the strip's left edge.
const geometry = `(()=>{const s=document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]');
  const b=getComputedStyle(s,'::before'), a=getComputedStyle(s,'::after');
  const t=document.createElement('span'); t.textContent=s.dataset.label;
  t.style.cssText='position:absolute;visibility:hidden;white-space:nowrap;left:0;top:0';
  for (const k of ['fontFamily','fontSize','fontWeight','fontStyle','letterSpacing','textTransform','fontStretch','fontVariant']) t.style[k]=b[k];
  s.append(t); const w=t.getBoundingClientRect().width; t.remove();
  const max=parseFloat(b.maxWidth); const shown=Number.isFinite(max)?Math.min(w,max):w;
  return {label:Math.ceil(shown), line:Math.round(parseFloat(b.left)||0)+Math.round(parseFloat(a.left)), full:Math.ceil(w)}})()`;
const LONG = 'Claude · main';

try {
  await go(`${PAGE}?skin=minimal`);
  await ev(`localStorage.clear()`); await go(`${PAGE}?skin=minimal`);
  await check('no boot errors', 'window.__errs', []);
  // Control: the fixture's own short labels keep the old 44px column, so nothing moves for a short-named house.
  await check("short labels keep the 44px column", `getComputedStyle(document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]')).paddingLeft`, '44px');
  for (const skin of SKINS) {
    await ev(`document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]').dataset.label=${JSON.stringify(LONG)}`);
    // A skin change re-measures (syncTheme): go through another skin and back, the way a viewer would.
    await ev(pick('skin', skin === 'minimal' ? 'glass' : 'minimal')); await sleep(500);
    await ev(pick('skin', skin)); await sleep(700);
    const g = await ev(geometry);
    const ok = typeof g === 'object' && g.label + 2 <= g.line && g.label === g.full;
    ok ? pass++ : fail++;
    console.log(`${ok ? '  ✓' : '  ✗'} ${skin}: "${LONG}" ends before the strip's line, uncut${ok ? '' : `\n    got ${JSON.stringify(g)}`}`);
  }
  // The node track starts where the line does: a node at t=0 sits on the line's start.
  await ev(pick('skin', 'minimal')); await sleep(600);
  await check('a node at the start of the range sits where the line starts', `(()=>{const s=document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]');const n=document.createElement('li');n.className='nw-node';n.style.setProperty('--t','0');s.append(n);const r=n.getBoundingClientRect(),sr=s.getBoundingClientRect();n.remove();return Math.abs((r.left+r.width/2-sr.left)-parseFloat(getComputedStyle(s,'::after').left))<=1})()`, true);
  // Past the cap, the label is cut with an ellipsis instead of pushing the track off the panel.
  await ev(`document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]').dataset.label='An extremely long persona name · and its lane'`);
  await ev(pick('skin', 'glass')); await sleep(500); await ev(pick('skin', 'minimal')); await sleep(700);
  await check('a label past the cap is cut short of the line', `(()=>{const g=${geometry};return g.label+2<=g.line&&g.label<g.full&&g.line<=150})()`, true);
  // Vertical lays the timeline out its own way (labels over the strips); the measured column must not leak into it.
  await ev(pick('layout', 'column')); await sleep(400);
  await check("Vertical's strips keep no label padding", `getComputedStyle(document.querySelector('.nw-app > .nw-timeline .nw-strip[data-mode="expanded"]')).paddingLeft`, '0px');
  await ev(pick('layout', 'row')); await sleep(300);
} finally {
  ws.close(); ch.kill();
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
