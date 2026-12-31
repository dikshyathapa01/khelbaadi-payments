// The HTTP API. The contract is in docs/payments-spec.md (section P9).
import { ApiError, readJson, readRaw, sendHtml, sendJson } from './http.js';
import { createHold, getHold, holdView, releaseHold, slotGrid } from './holds.js';
import { cancelBooking, getBooking, handleReturn, handleWebhook, startCheckout } from './payments.js';
import { istParts } from './ist.js';
import { getPitch, venues } from './venues.js';

export function registerRoutes(router) {
  router.get('/api/health', ({ res, now }) => sendJson(res, 200, { ok: true, today: istParts(now).date }));

  router.get('/api/venues', ({ res }) => {
    sendJson(res, 200, { venues: venues.map((v) => ({ id: v.id, name: v.name, pitches: v.pitches })) });
  });

  router.get('/api/slots', ({ res, url, db, now }) => {
    const pitch = getPitch(url.searchParams.get('pitch'));
    if (!pitch) throw new ApiError(404, 'NO_SUCH_PITCH', 'There is no pitch with that id.');
    const date = url.searchParams.get('date') ?? '';
    sendJson(res, 200, { pitch: pitch.id, date, slots: slotGrid(db, pitch, date, now) });
  });

  router.post('/api/holds', async ({ req, res, db, now }) => {
    sendJson(res, 201, createHold(db, await readJson(req), now));
  });

  router.get('/api/holds/:id', ({ res, params, db, now }) => {
    const hold = getHold(db, params.id);
    if (!hold) throw new ApiError(404, 'NO_SUCH_HOLD', 'There is no such hold.');
    sendJson(res, 200, holdView(db, hold, now));
  });

  router.delete('/api/holds/:id', ({ res, params, db, now }) => {
    releaseHold(db, params.id, now);
    sendJson(res, 204);
  });

  // ---- payments: the functions in src/payments.js decide what happens (rules P2-P8)
  router.post('/api/holds/:id/checkout', async (ctx) => {
    const { status, body } = await startCheckout(ctx, ctx.params.id);
    sendJson(ctx.res, status, body);
  });

  router.get('/pay/return', async (ctx) => {
    const { status, html } = await handleReturn(ctx, Object.fromEntries(ctx.url.searchParams));
    sendHtml(ctx.res, status, html);
  });

  router.post('/webhooks/kaudi', async (ctx) => {
    const raw = await readRaw(ctx.req);
    const { status, body } = await handleWebhook(ctx, raw, ctx.req.headers);
    sendJson(ctx.res, status, body);
  });

  router.get('/api/bookings/:ref', (ctx) => {
    sendJson(ctx.res, 200, getBooking(ctx, ctx.params.ref));
  });

  router.post('/api/bookings/:ref/cancel', async (ctx) => {
    const { status, body } = await cancelBooking(ctx, ctx.params.ref, await readJson(ctx.req));
    sendJson(ctx.res, status, body);
  });
}
