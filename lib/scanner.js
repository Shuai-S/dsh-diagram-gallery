/**
 * Workspace diagram scanner.
 *
 * Reads the global workspace registry (~/.dsh/storages/workspace.json,
 * shape: { tables: { workspaces: { <uuid>: { path, title } } } }) and walks
 * each workspace for previewable diagram artifacts:
 *
 *   - <ws>/.archify/<type>-<slug>-<timestamp>/<slug>.html  (archify deliverables)
 *   - <ws>/diagrams/**.{html,mmd,mermaid}                  (diagram-design outputs + mermaid)
 *   - <ws>/{docs/diagrams,docs}/**.{mmd,mermaid}           (mermaid sources; docs/ html = ordinary docs)
 *   - <ws>/<plugin>/diagrams/**                            (plugin-owned diagrams)
 *
 * Two families of html under .archify/ are report scaffolding rather than
 * diagrams and are excluded by default: "*.review/" QA screenshot dirs and
 * archify's own "visual-check*" harness dirs plus "<slug>.visual-check.html"
 * review pages. Both defaults are documented in the README and can be
 * re-included with a "!"-prefixed excludedPatterns entry.
 *
 * Worktree support (v0.6.5): DSH panel sessions bound to a git worktree keep
 * their checkout at <ws>/.agents/worktrees/<name>/. Those artifacts are
 * ordinary deliverables of the same workspace, so every worktree directory
 * gets the SAME rule set as the main checkout (see scanRoot) instead of being
 * skipped by the generic dot-directory guard. relPath stays workspace-relative
 * — ".agents/worktrees/<name>/.archify/<run>/<file>" — so copies from
 * different worktrees are distinguishable and ids stay unique, while wsId
 * stays the parent workspace so session scoping in the client keeps matching.
 *
 * Every returned path is guaranteed to live inside a registered workspace so
 * the HTTP layer can re-verify against the same list before serving: a
 * worktree whose realpath escapes the workspace is never scanned.
 */

import fs from 'node:fs';
import path from 'node:path';

export const DIAGRAM_EXTS = new Set(['.html', '.mmd', '.mermaid']);
const HTML_EXT = '.html';

function readWorkspaces(registryPath) {
  let raw;
  try {
    raw = fs.readFileSync(registryPath, 'utf8');
  } catch {
    return [];
  }
  let json;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const table = json?.tables?.workspaces;
  if (!table || typeof table !== 'object') return [];
  const out = [];
  for (const [id, ws] of Object.entries(table)) {
    if (!ws || typeof ws.path !== 'string' || !ws.path) continue;
    let real;
    try {
      real = fs.realpathSync(ws.path);
    } catch {
      continue; // workspace gone from disk
    }
    out.push({ id, path: real, title: typeof ws.title === 'string' && ws.title ? ws.title : path.basename(real), sessionIds: Array.isArray(ws.sessionIds) ? ws.sessionIds : [], lastActivity: 0 });
  }
  return out;
}

/** docs/diagrams keeps mermaid sources only; html there is an ordinary doc. */
const MERMAID_EXTS = new Set(['.mmd', '.mermaid']);

/**
 * Per-root scan rules, applied identically to the workspace checkout and to
 * every git worktree under <ws>/.agents/worktrees/*. Paths are root-relative.
 */
const ROOT_RULES = [
  // archify deliverables: every html under .archify/ (repairs included)
  { dir: '.archify', exts: null },
  // conventional doc folders: diagrams/ admits html (diagram-design skill
  // convention), docs/ keeps mmd-only because html pages there are ordinary
  // documents, not diagrams.
  { dir: 'diagrams', exts: DIAGRAM_EXTS },
  { dir: 'docs/diagrams', exts: MERMAID_EXTS }
];

function walk(dir, depth, out, extFilter, isExcluded) {
  if (depth > 4) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    // Built-in + configured exclusions, tested against the entry name:
    // directory names for *.review / visual-check*, file names for
    // *.visual-check.html. See buildExclusions().
    if (isExcluded(e.name, e.isDirectory())) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(full, depth + 1, out, extFilter, isExcluded);
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (extFilter ? extFilter.has(ext) : DIAGRAM_EXTS.has(ext)) out.push(full);
    }
  }
}

/**
 * Built-in exclusions, applied before any user pattern.
 *
 *   - "*.review" dirs: QA screenshot bundles whose HTML references sibling PNGs
 *     the preview whitelist never serves.
 *   - "visual-check" / "visual-check-<n>" dirs and "<slug>.visual-check.html"
 *     files: archify's own visual-review harness (screenshots + one report page
 *     per check). They sit inside the run dir next to the real deliverable and
 *     would otherwise fill the menu with look-alike entries.
 *
 * User excludedPatterns extend the defaults: a regex is tested against the
 * entry name (directory names for dirs, base names for files), and a pattern
 * prefixed with "!" re-includes matching built-in defaults, so the evidence
 * pages can be opted back in:
 *   excludedPatterns: ["!^visual-check"]
 * Explicit user excludes always win over re-includes, and an invalid regex is
 * ignored instead of failing the whole scan.
 */
const DEFAULT_DIR_EXCLUDES = [/^visual-check(-\d+)?$/, /\.review/];
const DEFAULT_FILE_EXCLUDES = [/\.visual-check\.html$/];

function toRegExp(source) {
  if (source instanceof RegExp) return source;
  try {
    return new RegExp(String(source));
  } catch {
    return null;
  }
}

/** Build the name predicate shared by every walk and by worktree discovery. */
function buildExclusions(patterns) {
  const userRes = [];
  const optInRes = [];
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const negated = trimmed.startsWith('!');
    const re = toRegExp(negated ? trimmed.slice(1) : trimmed);
    if (!re) continue;
    if (negated) optInRes.push(re);
    else userRes.push(re);
  }
  return function isExcluded(name, isDir) {
    if (userRes.some(re => re.test(name))) return true;    // explicit user exclude wins
    if (optInRes.some(re => re.test(name))) return false;   // "!" re-includes a default
    return (isDir ? DEFAULT_DIR_EXCLUDES : DEFAULT_FILE_EXCLUDES).some(re => re.test(name));
  };
}

/**
 * Run the full rule set against ONE scan root (a workspace checkout or a
 * worktree of it). Found absolute paths are appended to `out`.
 *
 * Rules, in order: .archify/** html, diagrams/** {html,mmd,mermaid},
 * docs/diagrams/** {mmd,mermaid}, first-level plugin-dir diagrams/ (gated by
 * the pluginDiagrams toggle) and config extraDirs (root-relative, never
 * escaping the root). Directory dot-names stay skipped inside every walk —
 * only the deliberately named .archify/ entry point is exempt.
 */
function scanRoot(root, rules, out) {
  for (const rule of ROOT_RULES) walk(path.join(root, rule.dir), 0, out, rule.exts, rules.isExcluded);
  // per-plugin diagrams: each first-level PLUGIN dir carries its own
  // diagrams/ folder (<root>/<plugin>/diagrams/**), so an architecture
  // diagram lives beside the code it documents. A first-level dir counts as a
  // plugin when it has its own package.json; plain asset/doc dirs (docs/,
  // assets/, scripts/) are not swept. Toggle: pluginDiagrams.
  if (rules.pluginDiagrams) {
    let pluginDirs = [];
    try {
      pluginDirs = fs.readdirSync(root, { withFileTypes: true })
        .filter(en => en.isDirectory() && !en.name.startsWith('.'))
        .filter(en => !rules.isExcluded(en.name, true))
        .filter(en => { try { return fs.existsSync(path.join(root, en.name, 'package.json')); } catch { return false; } });
    } catch { /* root gone mid-scan */ }
    for (const pd of pluginDirs) {
      walk(path.join(root, pd.name, 'diagrams'), 0, out, DIAGRAM_EXTS, rules.isExcluded);
    }
  }
  // config extraDirs: root-relative paths, never escaping the root
  for (const extra of rules.extraDirs) {
    if (typeof extra !== 'string' || !extra.trim() || path.isAbsolute(extra)) continue;
    const target = path.join(root, extra);
    const rel = path.relative(root, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    walk(target, 0, out, DIAGRAM_EXTS, rules.isExcluded);
  }
}

/**
 * Worktree roots of one workspace: <ws>/.agents/worktrees/<name>/.
 *
 * Generic DSH layout (any workspace, any user), created by worktree-bound
 * panel sessions. Defensive by design: a missing/unreadable .agents tree, a
 * dangling or deleted worktree, a non-directory entry and a worktree whose
 * realpath escapes the workspace all yield "no extra root" instead of an
 * error. The escape check preserves the scanner invariant that every emitted
 * path is servable by safeResolve() (realpath inside ws.path).
 */
function worktreeRoots(wsPath, isExcluded) {
  const base = path.join(wsPath, '.agents', 'worktrees');
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return []; // no worktrees for this workspace (the common case)
  }
  const roots = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (isExcluded(e.name, true)) continue;
    const dir = path.join(base, e.name);
    let st;
    try {
      st = fs.statSync(dir);      // follows a symlinked worktree; throws when deleted
    } catch {
      continue;                    // dangling entry / removed worktree
    }
    if (!st.isDirectory()) continue;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      continue;
    }
    const rel = path.relative(wsPath, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue; // escapes the workspace
    roots.push(dir);
  }
  return roots;
}

function titleFromHtml(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const m = buf.toString('utf8', 0, n).match(/<title>([^<]{0,120})<\/title>/i);
    if (m) return m[1].trim();
  } catch { /* fallthrough */ }
  return null;
}

function lastSessionActivity(encodedDir) {
  // encodedDir like --Users-zs-MyCode-dsh-work-- ; newest mtime of session files
  let best = 0;
  let entries;
  try {
    entries = fs.readdirSync(encodedDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.indexOf('session-') !== 0) continue;
    let files;
    try {
      files = fs.readdirSync(path.join(encodedDir, e.name));
    } catch {
      continue;
    }
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(encodedDir, e.name, f));
        if (st.mtimeMs > best) best = st.mtimeMs;
      } catch { /* ignore */ }
    }
  }
  return best;
}

/**
 * @param {{ registryPath?: string, sessionsRoot?: string, excludedPatterns?: string[], pluginDiagrams?: boolean, extraDirs?: string[] }} [opts]
 * @returns {{ workspaces: Array, diagrams: Array<{id, kind, wsId, wsTitle, wsPath, file, relPath, label, sublabel, mtime, size}> }}
 *
 * relPath/sublabel are workspace-relative; for worktree artifacts they carry
 * the ".agents/worktrees/<name>/..." prefix so the UI can tell copies apart.
 * id = wsId + ':' + relPath, hence unique across worktrees by construction.
 */
export function scanDiagrams(opts = {}) {
  const registryPath = opts.registryPath || path.join(process.env.HOME || '', '.dsh', 'storages', 'workspace.json');
  const workspaces = readWorkspaces(registryPath);
  const sessionsRoot = opts.sessionsRoot || path.join(process.env.HOME || '', '.dsh', 'sessions');
  // Scan rules are data-driven (v0.5): they arrive as plugin Config and are
  // hot via volatile settings writes — no host restart needed for rule edits.
  // Built-in exclusions (visual-check harness pages, *.review dirs) ship with
  // the plugin; user excludedPatterns extend them and "!"-entries opt back in.
  const isExcluded = buildExclusions(opts.excludedPatterns);
  const pluginDiagrams = opts.pluginDiagrams !== false;
  const extraDirs = Array.isArray(opts.extraDirs) ? opts.extraDirs : [];
  const rules = { isExcluded, pluginDiagrams, extraDirs };
  const diagrams = [];
  for (const ws of workspaces) {
    const encodedDir = path.join(sessionsRoot, '--' + ws.path.split(path.sep).filter(Boolean).join('-') + '--');
    ws.lastActivity = lastSessionActivity(encodedDir);
    const found = [];
    // Same rule set, applied to the main checkout first and then to every git
    // worktree of this workspace. Main-checkout results are unaffected: the
    // worktree roots only append.
    const roots = [ws.path, ...worktreeRoots(ws.path, isExcluded)];
    for (const root of roots) scanRoot(root, rules, found);
    const seen = new Set();
    for (const file of found) {
      if (seen.has(file)) continue;   // an extraDir may overlap a standard rule
      seen.add(file);
      const relPath = path.relative(ws.path, file);
      const ext = path.extname(file).toLowerCase();
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      const kind = ext === HTML_EXT ? 'html' : 'mermaid';
      let label;
      if (kind === 'html') {
        const t = titleFromHtml(file);
        label = t || path.basename(file, ext);
      } else {
        label = path.basename(file);
      }
      // group label: the .archify run directory, the doc folder, or — for a
      // worktree artifact — the ".agents/worktrees/<name>/..." prefix
      const relDir = path.dirname(relPath);
      diagrams.push({
        id: ws.id + ':' + relPath,
        kind,
        wsId: ws.id,
        wsTitle: ws.title,
        wsPath: ws.path,
        file,
        relPath,
        label,
        sublabel: relDir,
        mtime: st.mtimeMs,
        size: st.size
      });
    }
  }
  diagrams.sort((a, b) => b.mtime - a.mtime);
  return { workspaces, diagrams };
}
