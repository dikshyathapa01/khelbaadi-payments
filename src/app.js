// Builds the HTTP server and opens the database. Used by server.js, the tests and tools/scenarios.js.
// createApp({ dbPath, publicBaseUrl, gateway: { baseUrl, keyId, keySecret, webhookSecret, timeoutMs } })
// returns { server, db, config }. Read settings from ctx.config while handling a request (not once
// at start-up): the scenario runner fills in publicBaseUrl after the server has started.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { clock } from './clock.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createKaudiClient } from './gateway-client.js';
import { ApiError, Router, sendJson, serveStatic } from './http.js';
import { registerRoutes } from './routes.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

export function createApp(options = {}) {
  const defaults = loadConfig();
  const config = {
    publicBaseUrl: options.publicBaseUrl ?? defaults.publicBaseUrl,
    gateway: { ...defaults.gateway, ...(options.gateway ?? {}) },
  };
  const db = openDb(options.dbPath ?? ':memory:');
  let gateway = null;
  const router = new Router();
  registerRoutes(router);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      const found = router.match(req.method, url.pathname);
      if (found.handler) {
        gateway ??= createKaudiClient(config.gateway);
        await found.handler({ req, res, url, params: found.params, db, config, gateway, now: clock.now() });
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        if (found.allowed.length) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
        throw new ApiError(404, 'NOT_FOUND', 'No such API route.');
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(PUBLIC_DIR, url.pathname, res);
        return;
      }
      throw new ApiError(404, 'NOT_FOUND', 'Not found.');
    } catch (err) {
      if (err instanceof ApiError) {
        sendJson(res, err.status, { error: { code: err.code, message: err.message } });
        return;
      }
      console.error(err);
      if (!res.headersSent) sendJson(res, 500, { error: { code: 'INTERNAL', message: 'Something went wrong on our side.' } });
    }
  });

  return { server, db, config };
}
