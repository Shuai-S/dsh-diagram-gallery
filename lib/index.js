/**
 * dsh-diagram-gallery — host half.
 *
 * apply(ctx, config) is the single entry the loader invokes. Serving is
 * dual-mode (v0.3+):
 *
 *   1. webServer mode (preferred): when the profile provides the webServer
 *      service (desktop / web / superagent GUI profiles all do), the gallery
 *      handler is registered on it under /plugin/diagram-gallery, so the GUI
 *      page consumes everything same-origin — no dedicated port, and the
 *      multi-profile fight over port 3988 disappears.
 *   2. standalone mode (fallback): only when no webServer service shows up
 *      within WEBSERVER_WAIT_MS does the loopback-only HTTP server of v0.2
 *      start, keeping the plugin usable on minimal CLI profiles. If the
 *      webServer arrives later it wins and the standalone server retires.
 *
 * Lifecycle is exposed to the host through the usual dispose events.
 */

import { createGalleryServer, createGalleryHandler, GALLERY_BASE_PATH } from './server.js';
import { registerCommand } from './command.js';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

export const inject = [];

/**
 * Scan rules as Config (v0.5): projected into the plugin settings page and
 * hot-applied — settings writes arrive as volatile in-place config swaps, so
 * the request-time getScanCfg() reads below pick them up without any restart.
 *
 * Resilience (v0.6.2): schemastery is vendored under
 * lib/vendor/node_modules (canonical-vendored sync discipline, MIT, NOTICE
 * in lib/vendor) and required via a RELATIVE path — bare imports would be
 * intercepted by the loader's dependency routing (profileDependencyNames)
 * and fail on link installs whose profile graph lacks the package. If the
 * vendored copy is somehow absent the plugin STILL activates with default
 * scan rules — only the settings projection is lost.
 */
export let Config;
try {
  const mod = createRequire(import.meta.url)('./vendor/node_modules/@deepseek-ai/schemastery/lib/index.cjs');
  const z = mod.default ?? mod;
  Config = z.object({
    extraDirs: z.array(z.string())
      .default([])
      .description('额外扫描目录(工作区相对路径,如 assets/diagrams 或 dsh-xxx/diagrams)'),
    excludedPatterns: z.array(z.string())
      .default([])
      .description('排除的目录名正则(内建 \\.review 排除之外追加)'),
    pluginDiagrams: z.boolean()
      .default(true)
      .description('扫描各一级插件子目录的 diagrams/')
  });
} catch (err) {
  console.error('[dsh-diagram-gallery] Config schema unavailable:', err && (err.code || '') , err && err.message ? err.message.slice(0, 200) : err);
  Config = undefined;   // graceful: activate with default rules, no settings form
}

const DEFAULT_PORT = 3988;
/** Grace period for the webServer service before falling back to port 3988. */
const WEBSERVER_WAIT_MS = 3000;

export function apply(ctx, rawConfig) {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const port = Number(cfg.port) || Number(process.env.DIAGRAM_GALLERY_PORT) || DEFAULT_PORT;

  // Live scan-rule reader: cfg is mutated in place by volatile settings
  // writes, so reading per request applies rule edits with zero restart.
  const getScanCfg = () => ({
    extraDirs: Array.isArray(cfg.extraDirs) ? cfg.extraDirs : [],
    excludedPatterns: Array.isArray(cfg.excludedPatterns) ? cfg.excludedPatterns : [],
    pluginDiagrams: cfg.pluginDiagrams !== false
  });

  let standalone = null;        // fallback server handle ({ server, close })
  let webServerAttached = false;
  let fallbackTimer = null;
  let stopped = false;
  const commandDisposers = [];
  const manualDisposers = [];

  const writeState = (fields) => {
    try {
      const dir = path.join(process.env.HOME || '', '.dsh', 'plugin-state');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'dsh-diagram-gallery.json'), JSON.stringify({ ...fields, pid: process.pid, at: new Date().toISOString() }));
    } catch { /* best effort */ }
  };

  const startStandalone = () => {
    if (standalone || webServerAttached || stopped) return;
    const h = createGalleryServer({ port, registryPath: cfg.registryPath, getScanCfg });
    standalone = h;
    h.listen()
      .then(actual => {
        if (webServerAttached || stopped) {   // webServer won the race meanwhile
          if (standalone === h) standalone = null;
          h.close();
          return;
        }
        console.log('[dsh-diagram-gallery] standalone serving diagrams at http://127.0.0.1:' + actual);
        writeState({ mode: 'standalone', port: actual });
      })
      .catch(err => {
        console.error('[dsh-diagram-gallery] failed to start on port ' + port + ': ' + (err && err.message));
        if (standalone === h) standalone = null;
      });
  };

  const stopStandalone = () => {
    const s = standalone;
    standalone = null;
    if (s) Promise.resolve(s.close()).catch(() => {});
  };

  const attachWebServer = (webCtx, webServer) => {
    if (webServerAttached || stopped) return;
    if (!webServer || typeof webServer.register !== 'function') return;
    webServerAttached = true;
    if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }

    const route = {
      kind: 'prefix',
      path: GALLERY_BASE_PATH,
      handler: createGalleryHandler({
        basePath: GALLERY_BASE_PATH,
        cors: false,
        bindHosts: typeof webServer.host === 'string' ? [webServer.host] : [],
        registryPath: cfg.registryPath,
        getScanCfg,
        mode: 'webserver'
      })
    };

    let origin = '';
    try { origin = typeof webServer.getOrigin === 'function' ? webServer.getOrigin() : ''; } catch { /* not listening yet */ }

    if (typeof webCtx.effect === 'function') {
      // fiber-managed: registration follows the service lifecycle; the yielded
      // disposer is collected and unwound by the injecting fiber itself.
      try {
        webCtx.effect(function* () { yield webServer.register(route); }, 'dsh-diagram-gallery: webServer route');
      } catch (e) {
        webServerAttached = false;
        console.error('[dsh-diagram-gallery] webServer route registration failed, will fall back:', e && e.message);
        return;
      }
    } else {
      try { manualDisposers.push(webServer.register(route)); } catch (e) {
        webServerAttached = false;
        console.error('[dsh-diagram-gallery] webServer route registration failed, will fall back:', e && e.message);
        return;
      }
    }

    stopStandalone();   // in case the fallback won an earlier race
    console.log('[dsh-diagram-gallery] serving diagrams same-origin under ' + GALLERY_BASE_PATH + (origin ? ' (webServer ' + origin + ')' : ' (host webServer)'));
    writeState({ mode: 'webserver', basePath: GALLERY_BASE_PATH, webServerOrigin: origin || null });
  };

  // 1) fast path: the service may already be in the store when apply runs
  let ws = null;
  try { ws = typeof ctx.get === 'function' ? ctx.get('webServer') : null; } catch { /* store not ready */ }
  if (ws) attachWebServer(ctx, ws);

  // 2) otherwise wait for it; fall back to the dedicated port after the grace
  //    period. ctx.inject is the cordis contract: callback runs once the
  //    service exists, never fires (no throw) while it stays absent.
  if (!webServerAttached) {
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      if (!webServerAttached && !stopped) startStandalone();
    }, WEBSERVER_WAIT_MS);
    try {
      ctx.inject(['webServer'], (webCtx) => {
        let w = null;
        try { w = (webCtx && webCtx.webServer) || (typeof webCtx?.get === 'function' ? webCtx.get('webServer') : null); } catch { /* ignore */ }
        attachWebServer(webCtx, w);
      });
    } catch (e) {
      console.error('[dsh-diagram-gallery] ctx.inject unavailable, standalone-only mode:', e && e.message);
    }
  }

  // /diagram slash command (host-side registry, codemap-proven contract)
  try {
    for (const d of registerCommand(ctx)) commandDisposers.push(d);
  } catch (e) {
    console.error('[dsh-diagram-gallery] command registration failed:', e && e.message);
  }

  if (typeof ctx?.on === 'function' && typeof ctx?.once === 'function') {
    for (const evt of ['dispose', 'cordis/dispose', 'host/dispose']) {
      ctx.once(evt, () => {
        stopped = true;
        if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
        stopStandalone();
        for (const d of manualDisposers.splice(0)) { try { d(); } catch { /* ignore */ } }
        for (const d of commandDisposers.splice(0)) { try { d(); } catch { /* ignore */ } }
      });
    }
  }
}
