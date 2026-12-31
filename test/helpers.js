// Test helpers. The tests deliberately run in the America/Los_Angeles time zone:
// the shop must give the same answers on any computer.
process.env.TZ = 'America/Los_Angeles';
import { randomBytes } from 'node:crypto';

const { createApp } = await import('../src/app.js');
const { clock } = await import('../src/clock.js');
const { createGateway } = await import('../gateway/server.js');

async function listen(server) {
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * Starts the shop (in-memory database) and a Kaudi Pay sandbox (fictional) with fresh random keys.
 * The clock is frozen at `nowIso`. Use `sim` to pay, deliver webhooks and look at gateway orders/refunds,
 * exactly like tools/scenarios.js does. Always call close() at the end of a test.
 */
export async function startShop(nowIso = '2026-12-17T10:00:00+05:30') {
  clock.setFake(Date.parse(nowIso));
  const keys = { keyId: `kp_test_${randomBytes(4).toString('hex')}`, keySecret: randomBytes(16).toString('hex'), webhookSecret: `whsec_${randomBytes(16).toString('hex')}` };
  const gw = createGateway({ ...keys, autoDeliver: false });
  const gwBase = await listen(gw.server);
  const app = createApp({ dbPath: ':memory:', publicBaseUrl: 'http://127.0.0.1', gateway: { baseUrl: gwBase, ...keys, timeoutMs: 800 } });
  const base = await listen(app.server);
  app.config.publicBaseUrl = base;
  gw.sim.setWebhookUrl(`${base}/webhooks/kaudi`);

  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* HTML */ }
    return { status: res.status, text, body: json };
  }

  return {
    db: app.db,
    sim: gw.sim,
    keys,
    base,
    setNow: (iso) => clock.setFake(Date.parse(iso)),
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    del: (path) => call('DELETE', path),
    /** Opens a URL on the shop (for example a return URL from sim.returnUrlFor) and returns { status, text }. */
    visit: async (url) => {
      const res = await fetch(url.replace(/^http:\/\/[^/]+/, base), { redirect: 'manual' });
      return { status: res.status, text: await res.text() };
    },
    close: async () => {
      for (const s of [app.server, gw.server]) {
        s.closeAllConnections();
        await new Promise((resolve) => { s.close(() => resolve()); });
      }
      app.db.close();
    },
  };
}
