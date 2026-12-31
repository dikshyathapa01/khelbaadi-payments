// Holds: a customer keeps a slot for 10 minutes while paying. docs/payments-spec.md, rule P1.
import { randomUUID } from 'node:crypto';
import { ApiError } from './http.js';
import { daysBetween, istMs, istParts, isValidDate, toIstIso } from './ist.js';
import { normalisePhone } from './phone.js';
import { priceFor } from './tariff.js';
import { getPitch, makeSlotId, openHoursOf } from './venues.js';

export const HOLD_MS = 10 * 60 * 1000;
const MIN_NOTICE_MS = 60 * 60 * 1000;
const MAX_DAYS_AHEAD = 14;
const MAX_ACTIVE_HOLDS = 2;
const SLOT_ID_RE = /^([A-Z]+-[A-Z]\d)-(\d{4}-\d{2}-\d{2})-(\d{2})$/;

/** Runs fn inside one SQLite transaction. fn must be synchronous (no await inside). */
export function inTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function parseSlotId(slotId) {
  const m = SLOT_ID_RE.exec(String(slotId ?? ''));
  if (!m) return null;
  const pitch = getPitch(m[1]);
  if (!pitch || !openHoursOf(pitch.venue, m[2]).includes(Number(m[3]))) return null;
  return { slotId: m[0], pitch, date: m[2], hour: Number(m[3]) };
}

/** When a slot starts, in milliseconds since 1970. */
export function slotStartMs(slotId) {
  const m = SLOT_ID_RE.exec(slotId);
  return istMs(m[2], Number(m[3]));
}

/** 'held' becomes 'expired' once its 10 minutes are over, even before anything writes it down. */
export function effectiveState(hold, now) {
  return hold.state === 'held' && now >= hold.expires_at ? 'expired' : hold.state;
}

export function getHold(db, holdId) {
  return db.prepare('SELECT * FROM holds WHERE id = ?').get(String(holdId)) ?? null;
}

/** True if nobody else holds or has booked this slot right now (expired holds do not count). */
export function isSlotFreeFor(db, slotId, holdId, now) {
  const booked = db.prepare(`SELECT 1 FROM bookings WHERE slot_id = ? AND state = 'confirmed'`).get(slotId);
  if (booked) return false;
  const other = db.prepare(`SELECT 1 FROM holds WHERE slot_id = ? AND id <> ? AND state = 'held' AND expires_at > ?`).get(slotId, holdId, now);
  return !other;
}

export function holdView(db, hold, now) {
  const booking = db.prepare('SELECT ref FROM bookings WHERE hold_id = ?').get(hold.id);
  return {
    holdId: hold.id,
    slotId: hold.slot_id,
    amountPaise: hold.amount_paise,
    state: effectiveState(hold, now),
    expiresAt: toIstIso(hold.expires_at),
    bookingRef: booking?.ref ?? null,
  };
}

export function createHold(db, body, now) {
  if (!body || typeof body !== 'object' || typeof body.slotId !== 'string') throw new ApiError(400, 'INVALID_INPUT', 'slotId is required.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 40) throw new ApiError(400, 'INVALID_INPUT', 'Please give a name of 2 to 40 characters.');
  const phone = normalisePhone(body.phone);
  if (!phone) throw new ApiError(400, 'INVALID_PHONE', 'Please give a valid 10-digit Indian mobile number.');
  const slot = parseSlotId(body.slotId);
  if (!slot) throw new ApiError(404, 'NO_SUCH_SLOT', 'There is no such slot.');
  if (istMs(slot.date, slot.hour) - now < MIN_NOTICE_MS) throw new ApiError(422, 'TOO_SOON', 'Slots must be booked at least 60 minutes before they start.');
  if (daysBetween(istParts(now).date, slot.date) > MAX_DAYS_AHEAD) throw new ApiError(422, 'TOO_FAR', 'Slots can be booked up to 14 days ahead.');
  const amountPaise = priceFor(slot.pitch.id, slot.date, slot.hour);

  return inTransaction(db, () => {
    db.prepare(`UPDATE holds SET state = 'expired' WHERE slot_id = ? AND state = 'held' AND expires_at <= ?`).run(slot.slotId, now);
    const active = db.prepare(`SELECT COUNT(*) AS n FROM holds WHERE phone = ? AND state = 'held' AND expires_at > ?`).get(phone, now).n;
    if (active >= MAX_ACTIVE_HOLDS) throw new ApiError(409, 'HOLD_LIMIT', 'You already hold 2 slots. Pay for or release one first.');
    if (db.prepare(`SELECT 1 FROM bookings WHERE slot_id = ? AND state = 'confirmed'`).get(slot.slotId)) {
      throw new ApiError(409, 'SLOT_TAKEN', 'This slot is already booked.');
    }
    const id = randomUUID();
    try {
      db.prepare(`INSERT INTO holds (id, slot_id, pitch_id, phone, name, amount_paise, state, created_at, expires_at)
                  VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?)`).run(id, slot.slotId, slot.pitch.id, phone, name, amountPaise, now, now + HOLD_MS);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) throw new ApiError(409, 'SLOT_TAKEN', 'Someone else is holding this slot.');
      throw err;
    }
    return { holdId: id, slotId: slot.slotId, amountPaise, expiresAt: toIstIso(now + HOLD_MS) };
  });
}

export function releaseHold(db, holdId, now) {
  return inTransaction(db, () => {
    const hold = getHold(db, holdId);
    if (!hold) throw new ApiError(404, 'NO_SUCH_HOLD', 'There is no such hold.');
    const state = effectiveState(hold, now);
    if (state === 'held' || state === 'expired') db.prepare(`UPDATE holds SET state = 'released' WHERE id = ?`).run(hold.id);
    else if (state !== 'released') throw new ApiError(409, 'NOT_RELEASABLE', `A hold in state ${state} cannot be released.`);
  });
}

/** GET /api/slots: the grid of one pitch for one date. */
export function slotGrid(db, pitch, date, now) {
  if (!isValidDate(date)) throw new ApiError(400, 'INVALID_INPUT', 'date must be a real date written as YYYY-MM-DD.');
  const hh = (h) => `${String(h).padStart(2, '0')}:00`;
  return openHoursOf(pitch.venue, date).map((hour) => {
    const slotId = makeSlotId(pitch.id, date, hour);
    let status;
    if (db.prepare(`SELECT 1 FROM bookings WHERE slot_id = ? AND state = 'confirmed'`).get(slotId)) status = 'booked';
    else if (db.prepare(`SELECT 1 FROM holds WHERE slot_id = ? AND state = 'held' AND expires_at > ?`).get(slotId, now)) status = 'held';
    else if (istMs(date, hour) - now >= MIN_NOTICE_MS && daysBetween(istParts(now).date, date) <= MAX_DAYS_AHEAD) status = 'free';
    else status = 'closed';
    return { slotId, start: hh(hour), end: hh(hour + 1), pricePaise: priceFor(pitch.id, date, hour), status };
  });
}
