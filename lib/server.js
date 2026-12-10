/**
 * Gallery HTTP surface — one request handler, two serving modes.
 *
 *   webServer mode (preferred, v0.3+): createGalleryHandler is registered on
 *   the host webServer service under the /plugin/diagram-gallery prefix. The
 *   GUI page consumes it same-origin: no extra port, and no CORS headers are
 *   ever emitted, so cross-site reads are unreadable and cross-site
 *   preflights fail on the 405 OPTIONS answer.
 *
 *   standalone mode (fallback): for profiles without a webServer service,
 *   createGalleryServer binds 127.0.0.1:<port> exactly as v0.2 did and keeps
 *   the permissive CORS the old client pairing relied on.
 *
 * Endpoints (identical in both modes; basePath is stripped first):
 *   GET  /api/health              -> { ok, service, mode, port? }
 *   GET  /api/diagrams            -> { ok, port?, workspaces, diagrams }
 *   POST /api/debug-view-props    -> append-only local diagnostics; requires
 *                                    Content-Type: application/json (a
 *                                    cross-site simple request cannot send it)
 *   GET  /preview?path= | /source?path=
 *
 * Security model (P0):
 *   - the request source must normalize to loopback, or to the webServer bind
 *     host in webServer mode (a GUI bound to a LAN address must not leak
 *     workspace files to other LAN devices);
 *   - every request re-resolves the workspace registry and rejects any path
 *     whose realpath is not inside a registered workspace;
 *   - extension whitelist (.html/.mmd/.mermaid), no directory listing,
 *     no write endpoints;
 *   - CORS "*" only in standalone mode, where the consuming page origin
 *     necessarily differs from the API origin.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { scanDiagrams, DIAGRAM_EXTS } from './scanner.js';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mmd': 'text/plain; charset=utf-8',
  '.mermaid': 'text/plain; charset=utf-8'
};

/** Prefix under which the handler mounts on the host webServer. */
export const GALLERY_BASE_PATH = '/plugin/diagram-gallery';

function json(res, code, body, cors) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  };
  if (cors) headers['Access-Control-Allow-Origin'] = '*';
  res.writeHead(code, headers);
  res.end(JSON.stringify(body));
}

// ── composer-clearance injection ──────────────────────────────────────────
// The 图示 tab hosts preview pages inside an opaque-origin sandboxed iframe
// that spans the full view area; the GUI composer floats over its bottom
// band (the host overlay contract). The parent cannot touch the embedded
// document, so the page must reserve the band itself: this bootstrap is
// injected into every /preview HTML response and listens for the live
// clearance posted by the client bundle (composer height + gap; ResizeObserver
// keeps it synced while drafts grow). 176px is the documented composer
// default (152px) plus breathing room, applied until the first message.
const CLEARANCE_MARKER = 'data-dsh-diagram-gallery="composer-clearance"';
const CLEARANCE_BOOTSTRAP =
  '<style ' + CLEARANCE_MARKER + '>body{padding-bottom:176px}</style>' +
  '<script ' + CLEARANCE_MARKER + '>' +
  '(function(){addEventListener("message",function(e){var d=e&&e.data;' +
  'if(d&&typeof d.__dsgComposerClearance==="number"&&d.__dsgComposerClearance>=0){' +
  'document.body.style.paddingBottom=d.__dsgComposerClearance+"px"}})})();' +
  '</script>';

/** Inject the composer-clearance bootstrap once into an HTML string. */
export function withComposerClearance(html) {
  const s = typeof html === 'string' ? html : String(html);
  if (s.indexOf(CLEARANCE_MARKER) !== -1) return s;
  const closeAt = s.toLowerCase().lastIndexOf('</body>');
  if (closeAt === -1) return s + CLEARANCE_BOOTSTRAP;
  return s.slice(0, closeAt) + CLEARANCE_BOOTSTRAP + s.slice(closeAt);
}

/** Normalize a node socket remote address: strip zone id and IPv4 mapping. */
function normalizeRemote(addr) {
  if (typeof addr !== 'string' || !addr) return '';
  let a = addr;
  const zoneAt = a.indexOf('%');
  if (zoneAt !== -1) a = a.slice(0, zoneAt);
  if (/^::ffff:/i.test(a) && a.indexOf('.', 7) !== -1) a = a.slice(7);
  return a.toLowerCase();
}

function isLoopback(a) {
  return a === '::1' || a.startsWith('127.');
}

/**
 * Build the request handler shared by both serving modes.
 *
 * @param {{
 *   basePath?: string,    // route prefix to strip; '' when self-serving
 *   cors?: boolean,       // true = standalone mode (ACAO *, OPTIONS preflight)
 *   bindHosts?: string[], // extra admitted remote sources (webServer bind host)
 *   registryPath?: string,
 *   mode?: string,        // health payload mode label
 *   port?: number,        // standalone port, echoed in health/diagrams
 * }} [opts]
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createGalleryHandler(opts = {}) {
  const basePath = (opts.basePath || '').replace(/\/+$/, '');
  const cors = opts.cors === true;
  const mode = opts.mode || (cors ? 'standalone' : 'webserver');
  const registryPath = opts.registryPath;
  // Live scan rules: read per request so volatile settings writes apply
  // without any restart.
  const scanOpts = () => ({
    registryPath,
    ...(typeof opts.getScanCfg === 'function' ? opts.getScanCfg() : {})
  });
  const admitted = new Set((opts.bindHosts || []).map(normalizeRemote).filter(Boolean));

  return async function handleGalleryRequest(req, res) {
    const remote = normalizeRemote(req.socket && req.socket.remoteAddress);
    if (!isLoopback(remote) && !admitted.has(remote)) {
      return json(res, 403, { ok: false, error: 'remote source is not local' }, cors);
    }

    let parsed;
    let pathname;
    try {
      parsed = new URL(req.url ?? '/', 'http://x');
      pathname = parsed.pathname;
    } catch {
      return json(res, 400, { ok: false, error: 'bad request url' }, cors);
    }
    if (basePath) {
      if (pathname !== basePath && !pathname.startsWith(basePath + '/')) {
        return json(res, 404, { ok: false, error: 'not found (outside gallery prefix)' }, cors);
      }
      pathname = pathname.slice(basePath.length) || '/';
    }

    if (req.method === 'OPTIONS') {
      if (!cors) {
        // webServer mode is same-origin only: no ACAO means the browser blocks
        // every cross-origin preflight; same-origin requests send none.
        return json(res, 405, { ok: false, error: 'GET/POST only' }, false);
      }
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400'
      });
      return res.end();
    }
    if (req.method !== 'GET' && req.method !== 'POST') {
      return json(res, 405, { ok: false, error: 'GET/POST only' }, cors);
    }

    if (pathname === '/api/health') {
      const body = { ok: true, service: 'dsh-diagram-gallery', mode };
      if (mode === 'standalone') body.port = opts.port;
      return json(res, 200, body, cors);
    }

    if (pathname === '/api/diagrams') {
      const { workspaces, diagrams } = scanDiagrams(scanOpts());
      const body = {
        ok: true,
        workspaces: workspaces.map(w => ({ id: w.id, title: w.title, path: w.path, sessionIds: w.sessionIds, lastActivity: w.lastActivity })),
        diagrams
      };
      if (mode === 'standalone') body.port = opts.port;
      return json(res, 200, body, cors);
    }

    // Client-side diagnostics: the view component reports what its host
    // actually passed (props shape), so session scoping can be bound to real
    // field names instead of guesses. Appends to a bounded local state file.
    if (pathname === '/api/debug-view-props' && req.method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      if (!/^application\/json/i.test(ct)) {
        // application/json is a non-simple request: cross-site senders must
        // preflight first, and webServer mode never answers with ACAO.
        return json(res, 415, { ok: false, error: 'application/json required' }, cors);
      }
      let body = '';
      req.on('data', c => { body += c; if (body.length > 65536) req.destroy(); });
      req.on('end', () => {
        try {
          const stateDir = path.join(process.env.HOME || '', '.dsh', 'plugin-state');
          fs.mkdirSync(stateDir, { recursive: true });
          const file = path.join(stateDir, 'dsh-diagram-gallery-props.json');
          const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { entries: [] };
          prev.entries.push({ at: new Date().toISOString(), report: JSON.parse(body) });
          if (prev.entries.length > 20) prev.entries = prev.entries.slice(-20);
          fs.writeFileSync(file, JSON.stringify(prev, null, 2));
          json(res, 200, { ok: true }, cors);
        } catch (e) {
          json(res, 500, { ok: false, error: e.message }, cors);
        }
      });
      return;
    }

    if (pathname === '/preview' || pathname === '/source') {
      const { workspaces } = scanDiagrams(scanOpts());
      const hit = safeResolve(parsed.searchParams.get('path'), workspaces);
      if (!hit) return json(res, 403, { ok: false, error: 'path is outside registered workspaces or not a whitelisted diagram file' }, cors);
      let body;
      try {
        body = fs.readFileSync(hit.real);
      } catch (e) {
        return json(res, 500, { ok: false, error: 'read failed: ' + e.message }, cors);
      }
      const ext = path.extname(hit.real).toLowerCase();
      // /preview only: the interactive embed gets the composer-clearance
      // bootstrap; /source stays byte-identical to the file on disk.
      if (pathname === '/preview' && ext === '.html') {
        body = Buffer.from(withComposerClearance(body.toString('utf8')), 'utf8');
      }
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      };
      if (cors) headers['Access-Control-Allow-Origin'] = '*';
      res.writeHead(200, headers);
      return res.end(body);
    }

    return json(res, 404, { ok: false, error: 'not found' }, cors);
  };
}

function safeResolve(candidate, workspaces) {
  if (typeof candidate !== 'string' || !candidate) return null;
  let real;
  try {
    real = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  const hit = workspaces.find(ws => real === ws.path || real.startsWith(ws.path + path.sep));
  if (!hit) return null;
  const ext = path.extname(real).toLowerCase();
  if (!DIAGRAM_EXTS.has(ext)) return null;
  return { real, ws: hit };
}

/**
 * Standalone loopback server (v0.2 behavior, fallback only). Wraps the shared
 * handler with no prefix and standalone-mode CORS, and owns the lifecycle.
 */
export function createGalleryServer({ port = 3988, registryPath, getScanCfg } = {}) {
  const handler = createGalleryHandler({
    basePath: '',
    cors: true,
    bindHosts: ['127.0.0.1', '::1'],
    registryPath,
    getScanCfg,
    mode: 'standalone',
    port
  });
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(err => {
      try { json(res, 500, { ok: false, error: err && err.message }, true); } catch { /* response already owned */ }
    });
  });

  return {
    server,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve(server.address().port));
    }),
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}
