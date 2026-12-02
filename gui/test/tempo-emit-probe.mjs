#!/usr/bin/env node
// The fold cycle's tempo, emitter half (Ra, 12/1): a lane mid-cycle carries
// data-stage on its card AND its persona dot, and the fold-request row walks
// the phases. Snapshot built through the real assemble(), as the viewer does.
//
//   node gui/test/tempo-emit-probe.mjs
//
// Written by: claude-fable-5, 2026-12-01
import { assemble } from '../assemble.mjs';
import { renderPage } from '../emitter.mjs';

const cfg = {
  timezone: 'America/Los_Angeles', defaultLane: 'fable',
  schedule: { sleep: '02:00', wake: '08:00' },
  lanes: { fable: { targetTokens: 250_000, switchboard: true } },
  paths: { events: '/ev', wakecycle: '/wc', transcripts: '/tx', armedFile: '/armed', folds: '/folds', claudeSessions: '/cs' },
};
const NOW = Date.now();
const iso = (agoMs) => new Date(NOW - agoMs).toISOString();
const OLD = '6cec91b2-e57a-4fbd-8018-a59bf92211b3';

let failures = 0;
const check = (name, pass, detail) => {
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ` — ${detail}`}`);
  if (!pass) failures++;
};

const ev = (agoMs, kind, extra = {}) => JSON.stringify({ at: iso(agoMs), kind, lane: 'fable', ...extra });
const alive = JSON.stringify({ at: iso(30e3), kind: 'daemon-alive', armed: ['fable'] });
const io = (events) => ({
  readText: (p) => p === '/ev' ? events : p === '/armed' ? 'fable' : null,
  readDir: () => [], stat: () => null, readTail: () => null,
  livePids: () => [], psCommand: () => null, now: () => NOW,
});

// The real 12/1 cycle, paused between panel-closed and wake-launched.
const closed = [alive,
  ev(630e3, 'fold-requested', { tier: 'soft', session: OLD, deadline: null }),
  ev(517e3, 'folded', { session: OLD }),
  ev(481e3, 'fold-request-met', { session: OLD }),
  ev(120e3, 'panel-closed', { session: OLD }),
].join('\n');

// SKINS is the server's injection, not assemble's; the probe supplies one.
const page = (events) => renderPage({ ...assemble(cfg, io(events), '8h'), SKINS: [['minimal', 'Minimal']] });
const html = page(closed);

check('card carries data-stage="closed"', /class="nw-lane"[^>]*data-stage="closed"/.test(html),
  (html.match(/class="nw-lane"[^>]*>/) ?? ['no lane card'])[0].slice(0, 160));
check('persona dot carries data-stage="closed"', /<li data-lane="fable"[^>]*data-stage="closed"/.test(html),
  (html.match(/<li data-lane="fable"[^>]*>/) ?? ['no dot'])[0]);
check('fold-request row walks the phase', html.includes('Closed · reopening'),
  (html.match(/data-part="fold-request"[^>]*>[\s\S]{0,120}/) ?? ['no row'])[0]);
check('stage word is Closed', /data-part="state"[\s\S]{0,200}?>Closed</.test(html) || />Closed</.test(html),
  'no Closed word in state part');

// Launching phase: after wake-launched the row and word advance.
const launching = [closed, ev(60e3, 'wake-launched'), ev(59e3, 'wake-exec')].join('\n');
const html2 = page(launching);
check('launching: row reads Reopening now', html2.includes('Reopening now'), 'row text missing');
check('launching: data-stage="launching"', /data-stage="launching"/.test(html2), 'attr missing');

console.log(failures ? `${failures} FAILURES` : 'TEMPO EMIT PROBES CLEAN');
process.exit(failures ? 1 : 0);
