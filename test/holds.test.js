// Provided tests: holds and the slot grid (rule P1). These already pass in the kit; keep them green.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startShop } from './helpers.js';

test('P1 a hold costs the tariff price and lasts 10 minutes', async () => {
  const shop = await startShop('2026-12-17T10:00:00+05:30');
  try {
    const r = await shop.post('/api/holds', { slotId: 'VN-C1-2026-12-19-18', name: 'Test Player', phone: '90000 00201' });
    assert.equal(r.status, 201);
    assert.equal(r.body.amountPaise, 160000); // Saturday evening: ₹1,400 + ₹200
    assert.equal(r.body.expiresAt, '2026-12-17T10:10:00+05:30');
  } finally { await shop.close(); }
});

test('P1 one slot cannot be held twice', async () => {
  const shop = await startShop();
  try {
    assert.equal((await shop.post('/api/holds', { slotId: 'PL-F1-2026-12-18-19', name: 'One', phone: '9000000202' })).status, 201);
    const second = await shop.post('/api/holds', { slotId: 'PL-F1-2026-12-18-19', name: 'Two', phone: '9000000203' });
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'SLOT_TAKEN');
  } finally { await shop.close(); }
});

test('P1 one phone may hold at most 2 slots', async () => {
  const shop = await startShop();
  try {
    for (const h of [18, 19]) assert.equal((await shop.post('/api/holds', { slotId: `RAU-C1-2026-12-18-${h}`, name: 'Many', phone: '9000000204' })).status, 201);
    const third = await shop.post('/api/holds', { slotId: 'RAU-C1-2026-12-18-20', name: 'Many', phone: '+91 90000 00204' });
    assert.equal(third.body.error.code, 'HOLD_LIMIT');
  } finally { await shop.close(); }
});

test('P1 an old hold reads "expired" and the slot is free again', async () => {
  const shop = await startShop('2026-12-17T10:00:00+05:30');
  try {
    const { body } = await shop.post('/api/holds', { slotId: 'VN-C2-2026-12-18-07', name: 'Late', phone: '9000000205' });
    shop.setNow('2026-12-17T10:10:00+05:30');
    assert.equal((await shop.get(`/api/holds/${body.holdId}`)).body.state, 'expired');
    const grid = await shop.get('/api/slots?pitch=VN-C2&date=2026-12-18');
    assert.equal(grid.body.slots.find((s) => s.slotId === 'VN-C2-2026-12-18-07').status, 'free');
    assert.equal((await shop.post('/api/holds', { slotId: 'VN-C2-2026-12-18-07', name: 'Next', phone: '9000000206' })).status, 201);
  } finally { await shop.close(); }
});

test('P1 a released hold frees the slot', async () => {
  const shop = await startShop();
  try {
    const { body } = await shop.post('/api/holds', { slotId: 'VN-C1-2026-12-18-10', name: 'Changed Mind', phone: '9000000207' });
    assert.equal((await shop.del(`/api/holds/${body.holdId}`)).status, 204);
    assert.equal((await shop.get(`/api/holds/${body.holdId}`)).body.state, 'released');
    const grid = await shop.get('/api/slots?pitch=VN-C1&date=2026-12-18');
    assert.equal(grid.body.slots.find((s) => s.slotId === 'VN-C1-2026-12-18-10').status, 'free');
  } finally { await shop.close(); }
});

test('P1 slots that start within 60 minutes are closed', async () => {
  const shop = await startShop('2026-12-17T17:30:00+05:30');
  try {
    const grid = await shop.get('/api/slots?pitch=VN-C1&date=2026-12-17');
    const status = Object.fromEntries(grid.body.slots.map((s) => [s.start, s.status]));
    assert.equal(status['18:00'], 'closed');
    assert.equal(status['19:00'], 'free');
  } finally { await shop.close(); }
});
