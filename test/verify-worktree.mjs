#!/usr/bin/env node
/**
 * dsh-diagram-gallery — worktree scan verification (v0.6.5).
 *
 * Self-contained check for "<ws>/.agents/worktrees/<name>/" artifacts showing
 * up in the gallery. Plain node, no dependencies, no network, no long-lived
 * server: it drives createGalleryHandler() with a simulated loopback request
 * and reads it back, exactly like the GUI would.
 *
 *   node test/verify-worktree.mjs
 *
 * Part A — fixture workspace in os.tmpdir():
 *   - the pre-fix (main-checkout) diagram list is asserted byte-identical to
 *     the documented rule set, so the fix is additions-only;
 *   - worktree artifacts appear with a workspace-relative relPath and a
 *     unique id, wsId stays the parent workspace;
 *   - GET /api/diagrams lists them and GET /preview?path= serves them;
 *   - a worktree whose realpath escapes the workspace is not listed/served;
 *   - missing .agents dir, broken/dangling worktree entry, unreadable
 *     worktree and duplicate run names across worktrees never throw;
 *   - archify's visual-check review scaffolding (visual-check dirs,
 *     visual-check-<n> dirs, *.visual-check.html pages) is excluded by
 *     default while the real deliverable in the same run dir stays listed,
 *     and excludedPatterns can extend or "!"-re-include those defaults.
 *
 * Part B — this machine's real workspaces (skipped when absent):
 *   - scanDiagrams() against ~/.dsh/storages/workspace.json;
 *   - asserts worktree .archify html deliverables are listed and servable,
 *     and specifically reports the wsj-prod run when it exists;
 *   - when DSG_BASELINE points at a pre-fix JSON snapshot
 *     ({ diagrams: [{ id }] }), asserts every baseline id is still present.
 *
 * Exit code 0 = all asserted, 1 = at least one failure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDiagrams } from '../lib/scanner.js';
import { createGalleryHandler, GALLERY_BASE_PATH } from '../lib/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
let failures = 0;
let checks = 0;

function ok(cond, label, detail) {
  checks++;
  if (cond) { console.log('  ok   ' + label); return true; }
  failures++;
  console.log('  FAIL ' + label + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
  return false;
}
function eqSet(actual, expected, label) {
  const a = [...actual].sort(), b = [...expected].sort();
  return ok(a.length === b.length && a.every((v, i) => v === b[i]), label, { expected: b, actual: a });
}

// ── fixture ────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsg-worktree-verify-'));
const mk = (p, body = '') => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};
const html = (title) => '<!doctype html><html><head><title>' + title + '</title></head><body><p>fixture</p></body></html>';
const inside = (...p) => path.join(tmp, ...p);

// workspace A: the interesting one
const wsA = inside('ws-a');
mk(path.join(wsA, '.archify/architecture-demo-20260101-0000/demo.html'), html('Demo Arch'));
mk(path.join(wsA, 'diagrams/flow.html'), html('Flow'));
mk(path.join(wsA, 'diagrams/flow.mmd'), 'graph TD; A-->B');
mk(path.join(wsA, 'docs/diagrams/seq.mmd'), 'sequenceDiagram');
mk(path.join(wsA, 'docs/guide.html'), html('Ordinary doc (must not be listed)'));
mk(path.join(wsA, 'plugin-one/package.json'), '{"name":"plugin-one"}');
mk(path.join(wsA, 'plugin-one/diagrams/plug.html'), html('Plug'));
mk(path.join(wsA, 'diagrams/qa.review/shot.html'), html('QA artifact (excluded)'));
// .archify-archive is dot-named and therefore never walked
mk(path.join(wsA, '.archify-archive/old-2025/old.html'), html('Archived (excluded)'));

// archify review scaffolding inside the SAME run dir as a real deliverable:
// visual-check/, visual-check-<n>/ harness dirs and a bare "*.visual-check.html"
// page must never be listed, while "visual-checks" (plural) is an ordinary dir
// name — the exclusion is anchored, not a substring match.
const runA = path.join(wsA, '.archify/architecture-demo-20260101-0000');
mk(path.join(runA, 'visual-check/demo.visual-check.html'), html('visual-check harness (excluded)'));
mk(path.join(runA, 'visual-check-2/demo.visual-check.html'), html('visual-check-2 harness (excluded)'));
mk(path.join(runA, 'visual-check-10/demo.visual-check.html'), html('visual-check-10 harness (excluded)'));
mk(path.join(runA, 'demo.visual-check.html'), html('bare visual-check page (excluded)'));
mk(path.join(runA, 'visual-checks/checks.html'), html('visual-checks (listed: not the review dir)'));

// worktree alpha: same run name + same html basename as the main checkout,
// plus its own diagrams/ and plugin dir copies.
const wtA = path.join(wsA, '.agents/worktrees/wt-alpha');
mk(path.join(wtA, '.archify/architecture-dup-20260101-0000/architecture.html'), html('Alpha Architecture'));
mk(path.join(wtA, '.archify/architecture-dup-20260101-0000/visual-check/architecture.visual-check.html'), html('worktree visual-check (excluded)'));
mk(path.join(wtA, 'diagrams/wt-flow.mmd'), 'graph LR; X-->Y');
mk(path.join(wtA, 'plugin-one/package.json'), '{"name":"plugin-one"}');
mk(path.join(wtA, 'plugin-one/diagrams/plug.html'), html('Plug (worktree copy)'));
// worktree beta: duplicate run name across worktrees
const wtB = path.join(wsA, '.agents/worktrees/wt-beta');
mk(path.join(wtB, '.archify/architecture-dup-20260101-0000/architecture.html'), html('Beta Architecture'));
// duplicate of the main checkout's run name too
mk(path.join(wtB, '.archify/architecture-demo-20260101-0000/demo.html'), html('Demo Arch (worktree copy)'));
// a worktree that is unreadable
const wtLocked = path.join(wsA, '.agents/worktrees/wt-locked');
mk(path.join(wtLocked, '.archify/run/x.html'), html('Locked'));
// a worktree symlinked outside the workspace: must not be scanned or served
const outside = inside('outside-wt');
mk(path.join(outside, '.archify/run/escape.html'), html('Escaped (must not be listed)'));
try {
  fs.symlinkSync(outside, path.join(wsA, '.agents/worktrees/wt-escape'), 'dir');
  fs.symlinkSync(inside('no-such-dir'), path.join(wsA, '.agents/worktrees/wt-broken'), 'dir');
} catch { /* symlinks unavailable: escape checks below auto-skip */ }
// a plain file inside worktrees/ and a dot-named entry: both ignored
mk(path.join(wsA, '.agents/worktrees/notes.txt'), 'not a worktree');

// workspace B: no .agents at all. workspace C: .agents but no worktrees/.
const wsB = inside('ws-b');
mk(path.join(wsB, '.archify/architecture-b-20260101-0000/b.html'), html('B'));
const wsC = inside('ws-c');
mk(path.join(wsC, '.archify/architecture-c-20260101-0000/c.html'), html('C'));
fs.mkdirSync(path.join(wsC, '.agents'), { recursive: true });

const registryPath = inside('workspace.json');
fs.writeFileSync(registryPath, JSON.stringify({
  tables: {
    workspaces: {
      'ws-a': { path: wsA, title: 'Alpha', sessionIds: ['session-alpha'] },
      'ws-b': { path: wsB, title: 'Bravo', sessionIds: [] },
      'ws-c': { path: wsC, title: 'Charlie', sessionIds: [] }
    }
  }
}));
const sessionsRoot = inside('sessions');

function lockUnreadable() {
  try { fs.chmodSync(wtLocked, 0o000); } catch { /* best effort */ }
}
function unlockUnreadable() {
  try { fs.chmodSync(wtLocked, 0o755); } catch { /* best effort */ }
}

// ── part A: fixture ────────────────────────────────────────────────────────
console.log('part A — fixture workspace ' + tmp);
lockUnreadable();
let snapshotA;
try {
  snapshotA = scanDiagrams({ registryPath, sessionsRoot });
} catch (err) {
  ok(false, 'scanDiagrams does not throw with unreadable worktree', String(err && err.message));
  snapshotA = { workspaces: [], diagrams: [] };
}
unlockUnreadable();

const byWs = (id) => snapshotA.diagrams.filter(d => d.wsId === id);
const rels = (id) => byWs(id).map(d => d.relPath);

// A1 pre-fix list: exactly the main-checkout rules, nothing more.
eqSet(rels('ws-a').filter(r => !r.startsWith('.agents/')),
  ['.archify/architecture-demo-20260101-0000/demo.html', 'diagrams/flow.html', 'diagrams/flow.mmd',
   'docs/diagrams/seq.mmd', 'plugin-one/diagrams/plug.html',
   '.archify/architecture-demo-20260101-0000/visual-checks/checks.html'],
  'main-checkout diagram list is unchanged (additions only)');

// A1b default exclusions: archify's visual-check scaffolding is not a diagram.
const segs = (rel) => rel.split('/');
ok(!rels('ws-a').some(r => /\.visual-check\.html$/i.test(r)), 'no *.visual-check.html page is listed (file-name net)');
ok(!rels('ws-a').some(r => segs(r).some(s => /^visual-check(-\d+)?$/.test(s))),
  'no visual-check/ or visual-check-<n>/ dir is walked');
ok(rels('ws-a').includes('.archify/architecture-demo-20260101-0000/demo.html'),
  'the real deliverable in the same run dir is still listed');
ok(rels('ws-a').some(r => r.includes('/visual-checks/checks.html')),
  'a look-alike dir name that does not match the rule (visual-checks/) is still scanned');
ok(!rels('ws-a').some(r => r.includes('qa.review')), 'excluded *.review/ dir is still skipped');
ok(!rels('ws-a').some(r => r.startsWith('.archify-archive')), 'dot-dirs other than the worktree entry point stay skipped');
ok(!rels('ws-a').some(r => r.startsWith('docs/guide.html')), 'docs/ html stays out of the list');

// A2 worktree artifacts appear, workspace-relative and distinguishable.
eqSet(rels('ws-a').filter(r => r.startsWith('.agents/worktrees/wt-alpha/')),
  ['.agents/worktrees/wt-alpha/.archify/architecture-dup-20260101-0000/architecture.html',
   '.agents/worktrees/wt-alpha/diagrams/wt-flow.mmd',
   '.agents/worktrees/wt-alpha/plugin-one/diagrams/plug.html'],
  'worktree alpha: .archify, diagrams/ and plugin-dir diagrams/ are all scanned');
eqSet(rels('ws-a').filter(r => r.startsWith('.agents/worktrees/wt-beta/')),
  ['.agents/worktrees/wt-beta/.archify/architecture-dup-20260101-0000/architecture.html',
   '.agents/worktrees/wt-beta/.archify/architecture-demo-20260101-0000/demo.html'],
  'worktree beta: duplicate run names across worktrees are all listed');
ok(!rels('ws-a').some(r => r.includes('wt-escape')), 'worktree escaping the workspace is not listed');
ok(!rels('ws-a').some(r => r.includes('wt-broken')), 'broken worktree symlink is skipped');
ok(!rels('ws-a').some(r => r.includes('wt-locked')), 'unreadable worktree contributes nothing and does not throw');
ok(new Set(snapshotA.diagrams.map(d => d.id)).size === snapshotA.diagrams.length, 'all diagram ids are unique');
ok(byWs('ws-a').every(d => d.wsId === 'ws-a'), 'worktree diagrams keep the parent workspace id');
const dupIds = byWs('ws-a').filter(d => d.relPath.endsWith('architecture-dup-20260101-0000/architecture.html'));
ok(dupIds.length === 2 && dupIds[0].id !== dupIds[1].id, 'identical run names in two worktrees get distinct ids');
const alphaDemo = byWs('ws-a').find(d => d.relPath === '.agents/worktrees/wt-alpha/diagrams/wt-flow.mmd');
ok(!!alphaDemo && alphaDemo.sublabel === '.agents/worktrees/wt-alpha/diagrams', 'worktree sublabel names the worktree', alphaDemo && alphaDemo.sublabel);
eqSet(rels('ws-b'), ['.archify/architecture-b-20260101-0000/b.html'], 'workspace without .agents still scans normally');
eqSet(rels('ws-c'), ['.archify/architecture-c-20260101-0000/c.html'], 'workspace with .agents but no worktrees/ still scans normally');

// A3 rules remain toggles: pluginDiagrams=false drops plugin-dir diagrams only.
const noPlugin = scanDiagrams({ registryPath, sessionsRoot, pluginDiagrams: false });
ok(!noPlugin.diagrams.some(d => d.relPath.includes('plugin-one/')), 'pluginDiagrams=false skips plugin-dir diagrams');
ok(noPlugin.diagrams.some(d => d.relPath.includes('wt-alpha/.archify/')), 'pluginDiagrams=false keeps worktree .archify');
// excludedPatterns is applied to worktree dir names as well.
const excluded = scanDiagrams({ registryPath, sessionsRoot, excludedPatterns: ['^wt-beta$'] });
ok(!excluded.diagrams.some(d => d.relPath.includes('/wt-beta/')), 'excludedPatterns is honoured for worktree dirs');
ok(excluded.diagrams.some(d => d.relPath.includes('/wt-alpha/')), 'excludedPatterns only removes what it matches');

// A3b excludedPatterns extend the built-in exclusions, and "!" opts back in.
// The pattern is tested against dir AND file names, so one entry re-includes
// both the visual-check* dirs and the *.visual-check.html pages inside them.
const optIn = scanDiagrams({ registryPath, sessionsRoot, excludedPatterns: ['!visual-check'] });
ok(optIn.diagrams.some(d => d.relPath.endsWith('/visual-check/demo.visual-check.html')),
  'a "!"-prefixed excludedPatterns entry re-includes visual-check dirs');
ok(optIn.diagrams.some(d => d.relPath.endsWith('/visual-check-10/demo.visual-check.html')),
  'the opt-in covers the whole visual-check-<n> family');
const optInMixed = scanDiagrams({ registryPath, sessionsRoot, excludedPatterns: ['!visual-check', '^visual-check-2$'] });
ok(!optInMixed.diagrams.some(d => d.relPath.includes('/visual-check-2/')),
  'an explicit user exclude still wins over the "!" opt-in');
const extend = scanDiagrams({ registryPath, sessionsRoot, excludedPatterns: ['^visual-checks$'] });
ok(!extend.diagrams.some(d => d.relPath.includes('/visual-checks/')),
  'excludedPatterns extends the defaults to a custom dir name');
const plain = scanDiagrams({ registryPath, sessionsRoot });
const badRe = (() => {
  try { return scanDiagrams({ registryPath, sessionsRoot, excludedPatterns: ['[unterminated'] }); }
  catch (err) { return err; }
})();
ok(!(badRe instanceof Error) && badRe.diagrams.length === plain.diagrams.length,
  'an invalid excludedPatterns regex is ignored instead of failing the scan',
  badRe instanceof Error ? badRe.message : undefined);

// A4 HTTP layer: listing + preview end-to-end, loopback simulated.
const handler = createGalleryHandler({ registryPath, bindHosts: ['127.0.0.1'], mode: 'webserver' });
const call = (url) => new Promise((resolve, reject) => {
  const req = { method: 'GET', url, headers: {}, socket: { remoteAddress: '127.0.0.1' } };
  const res = {
    writeHead(code, headers) { this.statusCode = code; this.headers = headers || {}; },
    end(buf) {
      const body = Buffer.isBuffer(buf) ? buf : Buffer.from(buf === undefined ? '' : String(buf));
      resolve({ status: this.statusCode, headers: this.headers || {}, body });
    }
  };
  Promise.resolve(handler(req, res)).catch(reject);
});

const listRes = await call('/api/diagrams');
let listed = null;
try { listed = JSON.parse(listRes.body.toString('utf8')); } catch { /* asserted below */ }
ok(listRes.status === 200 && listed && listed.ok === true, 'GET /api/diagrams returns 200 + ok');
ok(!!listed && listed.diagrams.some(d => d.relPath.startsWith('.agents/worktrees/wt-alpha/')),
  'GET /api/diagrams lists worktree diagrams');

const alphaHtml = path.join(wtA, 'diagrams', 'wt-flow.mmd');
const served = await call('/preview?path=' + encodeURIComponent(path.join(wtA, '.archify/architecture-dup-20260101-0000/architecture.html')));
ok(served.status === 200 && /text\/html/.test(served.headers['Content-Type'] || ''),
  'GET /preview?path=<worktree html> serves 200 text/html', { status: served.status });
ok(served.body.includes('Alpha Architecture'), 'preview body is the worktree artifact');
ok(served.body.includes('data-dsh-diagram-gallery="composer-clearance"'), 'preview still injects the composer-clearance bootstrap');
const servedMmd = await call('/preview?path=' + encodeURIComponent(alphaHtml));
ok(servedMmd.status === 200 && /text\/plain/.test(servedMmd.headers['Content-Type'] || ''),
  'GET /preview?path=<worktree mmd> serves 200 text/plain');
const escapeFile = path.join(outside, '.archify/run/escape.html');
if (fs.existsSync(escapeFile)) {
  const denied = await call('/preview?path=' + encodeURIComponent(escapeFile));
  ok(denied.status === 403, 'preview of a file outside the workspace is 403 (security model intact)', { status: denied.status });
}
const deniedDoc = await call('/preview?path=' + encodeURIComponent(path.join(wsA, 'docs/guide.html')));
ok(deniedDoc.status === 200, 'sanity: a real .html inside the workspace is still servable by safeResolve');

// ── part B: this machine's real workspaces ────────────────────────────────
const realRegistry = path.join(os.homedir(), '.dsh', 'storages', 'workspace.json');
console.log('part B — real registry ' + realRegistry);
if (!fs.existsSync(realRegistry)) {
  console.log('  skip no workspace registry on this machine');
} else {
  const real = scanDiagrams();
  console.log('  info ' + real.workspaces.length + ' workspaces, ' + real.diagrams.length + ' diagrams');
  const wtDiagrams = real.diagrams.filter(d => /^\.agents[\\/]worktrees[\\/][^\\/]+[\\/]/.test(d.relPath));
  console.log('  info ' + wtDiagrams.length + ' diagram(s) found inside worktrees');
  for (const d of wtDiagrams) console.log('       ' + (d.wsTitle || d.wsId) + ' :: ' + d.relPath);
  ok(real.diagrams.every(d => d.wsPath && d.file.startsWith(d.wsPath + path.sep)),
    'every returned path still lives inside its workspace (safeResolve invariant)');
  ok(!real.diagrams.some(d => /\.visual-check\.html$/i.test(path.basename(d.relPath))),
    'real registry lists no *.visual-check.html review page');
  ok(!real.diagrams.some(d => d.relPath.split(/[\\/]/).some(s => /^visual-check(-\d+)?$/.test(s))),
    'real registry walks no visual-check/ review dir');

  const wsj = wtDiagrams.find(d => /wsj-prod-architecture\.html$/.test(d.relPath));
  if (wsj) {
    ok(true, 'wsj-prod worktree deliverable is listed: ' + wsj.relPath);
    // exact production mount: webServer prefix, same-origin, loopback source
    const realHandler = createGalleryHandler({ basePath: GALLERY_BASE_PATH, bindHosts: ['127.0.0.1'], mode: 'webserver' });
    const realCall = (url) => new Promise((resolve, reject) => {
      const req = { method: 'GET', url, headers: {}, socket: { remoteAddress: '127.0.0.1' } };
      const res = {
        writeHead(code, headers) { this.statusCode = code; this.headers = headers || {}; },
        end(buf) { resolve({ status: this.statusCode, headers: this.headers || {}, body: Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf || '')) }); }
      };
      Promise.resolve(realHandler(req, res)).catch(reject);
    });
    const runDir = path.posix.dirname(wsj.relPath.split(path.sep).join('/'));
    const runEntries = real.diagrams.filter(d => path.posix.dirname(d.relPath.split(path.sep).join('/')) === runDir);
    ok(runEntries.length === 1 && path.basename(runEntries[0].relPath) === 'wsj-prod-architecture.html',
      'the wsj-prod run dir yields exactly one entry: the deliverable', runEntries.map(d => d.relPath));
    const wsEntries = real.diagrams.filter(d => d.wsId === wsj.wsId);
    console.log('  info ' + (wsj.wsTitle || wsj.wsId) + ' lists ' + wsEntries.length + ' item(s):');
    for (const d of wsEntries) console.log('       ' + d.relPath);

    const realList = await realCall(GALLERY_BASE_PATH + '/api/diagrams');
    let realJson = null;
    try { realJson = JSON.parse(realList.body.toString('utf8')); } catch { /* asserted below */ }
    ok(realList.status === 200 && !!realJson &&
      realJson.diagrams.some(d => d.id === wsj.id && d.wsId === wsj.wsId),
      'real GET ' + GALLERY_BASE_PATH + '/api/diagrams lists the worktree deliverable', { status: realList.status });
    ok(!!realJson &&
      realJson.diagrams.filter(d => d.wsId === wsj.wsId).length === wsEntries.length &&
      !realJson.diagrams.some(d => /\.visual-check\.html$/i.test(d.relPath)),
      'real HTTP listing matches the scan and carries no review page', { status: realList.status });
    const r = await realCall(GALLERY_BASE_PATH + '/preview?path=' + encodeURIComponent(wsj.file));
    // /preview injects the composer-clearance bootstrap, so the body is the
    // artifact plus that small addition; /source would be byte-identical.
    ok(r.status === 200 && r.body.length >= wsj.size &&
      r.body.includes('data-dsh-diagram-gallery="composer-clearance"'),
      'real /preview?path=<wsj html> serves the artifact (200, >= file size, bootstrap injected)',
      { status: r.status, bytes: r.body.length, fileBytes: wsj.size });
  } else {
    console.log('  skip wsj-prod deliverable not present on this machine');
  }

  const baselinePath = process.env.DSG_BASELINE;
  if (baselinePath && fs.existsSync(baselinePath)) {
    const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const now = new Set(real.diagrams.map(d => d.id));
    const missing = (base.diagrams || []).filter(d => !now.has(d.id));
    ok(missing.length === 0, 'pre-fix diagram ids are all still present (' + (base.diagrams || []).length + ' baseline)', missing.map(d => d.id));
    const changed = (base.diagrams || []).filter(b => {
      const d = real.diagrams.find(x => x.id === b.id);
      return d && (d.relPath !== b.relPath || d.label !== b.label || d.kind !== b.kind || d.sublabel !== b.sublabel);
    });
    ok(changed.length === 0, 'pre-fix entries are otherwise identical (relPath/label/kind/sublabel)', changed.map(d => d.id));
  } else {
    console.log('  skip DSG_BASELINE not provided');
  }
}

// ── teardown ──────────────────────────────────────────────────────────────
unlockUnreadable();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log('\n' + (failures === 0 ? 'PASS' : 'FAIL') + ' — ' + (checks - failures) + '/' + checks + ' checks passed (' + REPO + ')');
process.exit(failures === 0 ? 0 : 1);
