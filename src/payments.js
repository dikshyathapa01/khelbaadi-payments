// Online payments with the Kaudi Pay sandbox (fictional). Rules P2-P10 in docs/payments-spec.md.
//
// YOUR WORK. Every exported function below is called by src/routes.js and must keep its name and
// its return shape. Until you write them they answer 501 NOT_WRITTEN.
//
// What a handler gets in `ctx`:
//   ctx.db       the SQLite database (node:sqlite DatabaseSync). Add your tables in db/migrations/002_*.sql
//   ctx.config   { publicBaseUrl, gateway: { baseUrl, keyId, keySecret, webhookSecret, timeoutMs } }
//   ctx.gateway  the Kaudi client from src/gateway-client.js: createOrder, fetchOrder, fetchPayment, refund
//   ctx.now      the current time in ms (from src/clock.js; tests and the scenario runner move it)
//
// Helpers you will want: getHold, effectiveState, isSlotFreeFor, slotStartMs, inTransaction (src/holds.js);
// GatewayError, verifyWebhookSignature, verifyReturnSignature (src/gateway-client.js); page, escapeHtml
// (src/pages.js); normalisePhone (src/phone.js); toIstIso (src/ist.js); formatRupees, formatHour (public/format.js).
import { randomBytes } from 'node:crypto';
import { ApiError } from './http.js';
import { effectiveState, getHold, inTransaction, isSlotFreeFor, slotStartMs } from './holds.js';
import { GatewayError, verifyReturnSignature, verifyWebhookSignature } from './gateway-client.js';
import { escapeHtml, page } from './pages.js';
import { normalisePhone } from './phone.js';
import { toIstIso } from './ist.js';

const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newBookingRef() {
  const bytes = randomBytes(6);
  let ref = '';
  for (const byte of bytes) ref += REF_CHARS[byte % REF_CHARS.length];
  return `KB-${ref}`;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeRefund(db, now, paymentId, holdId, amountPaise, idempotencyKey) {
  const existing = db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(paymentId);
  if (existing) return existing;
  try {
    db.prepare(`INSERT INTO refunds (payment_id, idempotency_key, amount_paise, status, requested_at)
                VALUES (?, ?, ?, 'requested', ?)`)
      .run(paymentId, idempotencyKey, amountPaise, now);
  } catch (err) {
    const byPayment = db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(paymentId);
    if (byPayment) return byPayment;
    throw err;
  }
  return db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(paymentId);
}

async function sendWrittenRefund(ctx, paymentId) {
  const refund = ctx.db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(paymentId);
  if (!refund || refund.status === 'processed') return refund;
  try {
    const result = await ctx.gateway.refund(paymentId, {
      amountPaise: refund.amount_paise,
      idempotencyKey: refund.idempotency_key,
    });
    inTransaction(ctx.db, () => {
      ctx.db.prepare(`UPDATE refunds SET refund_id = ?, status = 'processed', processed_at = ?
                      WHERE payment_id = ? AND status = 'requested'`)
        .run(result.id, ctx.now, paymentId);
      const payment = ctx.db.prepare('SELECT hold_id FROM payments WHERE payment_id = ?').get(paymentId);
      if (payment) {
        ctx.db.prepare(`UPDATE holds SET state = 'refunded'
                        WHERE id = ? AND state = 'refund_pending'`).run(payment.hold_id);
      }
    });
  } catch (err) {
    if (err instanceof GatewayError) return refund;
    throw err;
  }
  return ctx.db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(paymentId);
}

function decidePaymentInner(ctx, payment) {
    const existing = ctx.db.prepare('SELECT * FROM payments WHERE payment_id = ?').get(payment.id);
    if (existing) return existing;

    const order = ctx.db.prepare('SELECT * FROM orders WHERE order_id = ?').get(payment.order_id);
    if (!order) return null;
    const hold = getHold(ctx.db, order.hold_id);
    if (!hold) return null;

    if (payment.status === 'failed') {
      ctx.db.prepare(`INSERT INTO payments
        (payment_id, order_id, hold_id, amount_paise, status, decision, booking_ref, decided_at)
        VALUES (?, ?, ?, ?, 'failed', 'failed', NULL, ?)`)
        .run(payment.id, payment.order_id, hold.id, Number(payment.amount), ctx.now);
      return ctx.db.prepare('SELECT * FROM payments WHERE payment_id = ?').get(payment.id);
    }
    if (payment.status !== 'captured') return null;

    let decision = 'refunded';
    let bookingRef = null;
    let refundNeeded = true;

    const existingBooking = ctx.db.prepare(`SELECT ref FROM bookings WHERE hold_id = ? AND state = 'confirmed'`).get(hold.id);
    if (existingBooking) {
      bookingRef = existingBooking.ref;
      decision = 'refunded';
    } else if (Number(payment.amount) !== hold.amount_paise) {
      decision = 'refunded';
    } else if (['refund_pending', 'refunded', 'cancelled'].includes(hold.state)) {
      decision = 'refunded';
    } else if (slotStartMs(hold.slot_id) <= ctx.now) {
      decision = 'refunded';
      ctx.db.prepare(`UPDATE holds SET state = 'refund_pending' WHERE id = ? AND state = 'held'`).run(hold.id);
    } else if (!isSlotFreeFor(ctx.db, hold.slot_id, hold.id, ctx.now)) {
      decision = 'refunded';
      ctx.db.prepare(`UPDATE holds SET state = 'refund_pending' WHERE id = ? AND state = 'held'`).run(hold.id);
    } else {
      let ref;
      for (let i = 0; i < 20; i += 1) {
        ref = newBookingRef();
        try {
          ctx.db.prepare(`INSERT INTO bookings
            (ref, hold_id, slot_id, amount_paise, payment_id, state, created_at)
            VALUES (?, ?, ?, ?, ?, 'confirmed', ?)`)
            .run(ref, hold.id, hold.slot_id, hold.amount_paise, payment.id, ctx.now);
          break;
        } catch (err) {
          if (!String(err.message).includes('UNIQUE')) throw err;
          ref = null;
        }
      }
      if (!ref) throw new Error('Could not generate a unique booking reference');
      ctx.db.prepare(`UPDATE holds SET state = 'booked' WHERE id = ?`).run(hold.id);
      bookingRef = ref;
      decision = 'booked';
      refundNeeded = false;
    }

    ctx.db.prepare(`INSERT INTO payments
      (payment_id, order_id, hold_id, amount_paise, status, decision, booking_ref, decided_at)
      VALUES (?, ?, ?, ?, 'captured', ?, ?, ?)`)
      .run(payment.id, payment.order_id, hold.id, Number(payment.amount), decision, bookingRef, ctx.now);

    if (refundNeeded) {
      const current = getHold(ctx.db, hold.id);
      if (!['refund_pending', 'refunded', 'cancelled'].includes(current.state) &&
          !current.state.includes('booked')) {
        ctx.db.prepare(`UPDATE holds SET state = 'refund_pending' WHERE id = ? AND state IN ('held', 'expired', 'released')`)
          .run(hold.id);
      }
      writeRefund(ctx.db, ctx.now, payment.id, hold.id, Number(payment.amount), `refund-${payment.id}`);
    }
    return ctx.db.prepare('SELECT * FROM payments WHERE payment_id = ?').get(payment.id);
}

function decidePayment(ctx, payment) {
  return inTransaction(ctx.db, () => decidePaymentInner(ctx, payment));
}

export async function startCheckout(ctx, holdId) {
  const existingHold = getHold(ctx.db, holdId);
  if (!existingHold) throw new ApiError(404, 'NO_SUCH_HOLD', 'There is no such hold.');
  if (effectiveState(existingHold, ctx.now) !== 'held') {
    throw new ApiError(409, 'HOLD_NOT_ACTIVE', 'This hold is no longer active.');
  }

  const existing = ctx.db.prepare('SELECT * FROM orders WHERE hold_id = ?').get(holdId);
  if (existing) {
    return { status: 200, body: {
      orderId: existing.order_id,
      amountPaise: existing.amount_paise,
      checkoutUrl: `${ctx.config.gateway.baseUrl}/checkout/${existing.order_id}`,
    } };
  }

  let order = null;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      order = await ctx.gateway.createOrder({
        amountPaise: existingHold.amount_paise,
        receipt: existingHold.id,
        callbackUrl: `${ctx.config.publicBaseUrl}/pay/return`,
        notes: { slot_id: existingHold.slot_id },
      });
      break;
    } catch (err) {
      lastError = err;
      const retryable = err instanceof GatewayError &&
        (err.code === 'TIMEOUT' || err.code === 'UNREACHABLE' || err.status >= 500);
      if (!retryable || attempt === 2) break;
      await wait(50);
    }
  }
  if (!order) throw new ApiError(502, 'GATEWAY_UNAVAILABLE', 'The payment gateway is unavailable. Please try again.');

  let created = true;
  try {
    inTransaction(ctx.db, () => {
      ctx.db.prepare(`INSERT INTO orders
        (hold_id, order_id, amount_paise, currency, receipt, callback_url, created_at)
        VALUES (?, ?, ?, 'INR', ?, ?, ?)`)
        .run(existingHold.id, order.id, Number(order.amount), existingHold.id,
          `${ctx.config.publicBaseUrl}/pay/return`, ctx.now);
    });
  } catch (err) {
    if (!String(err.message).includes('UNIQUE')) throw err;
    created = false;
  }
  const saved = ctx.db.prepare('SELECT * FROM orders WHERE hold_id = ?').get(holdId);
  if (saved) {
    return { status: created ? 201 : 200, body: {
      orderId: saved.order_id,
      amountPaise: saved.amount_paise,
      checkoutUrl: `${ctx.config.gateway.baseUrl}/checkout/${saved.order_id}`,
    } };
  }
  throw lastError instanceof Error
    ? new ApiError(502, 'GATEWAY_UNAVAILABLE', 'The payment gateway is unavailable. Please try again.')
    : new ApiError(502, 'GATEWAY_UNAVAILABLE', 'The payment gateway is unavailable. Please try again.');
}

export async function handleWebhook(ctx, rawBody, headers) {
  const signature = headers['x-kaudi-signature'];
  if (!verifyWebhookSignature(rawBody, signature, ctx.config.gateway.webhookSecret)) {
    return { status: 401, body: { error: { code: 'BAD_SIGNATURE', message: 'The webhook signature is invalid.' } } };
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { status: 400, body: { error: { code: 'INVALID_INPUT', message: 'The request body must be a valid Kaudi event.' } } };
  }
  if (!event || typeof event.id !== 'string' || !event.type) {
    return { status: 400, body: { error: { code: 'INVALID_INPUT', message: 'This is not a Kaudi event.' } } };
  }

  let duplicate = false;
  let payment = null;
  if (event.type === 'payment.captured' || event.type === 'payment.failed') {
    payment = event.payload?.payment ?? null;
  }
  try {
    inTransaction(ctx.db, () => {
      const seen = ctx.db.prepare('SELECT 1 FROM processed_webhook_events WHERE event_id = ?').get(event.id);
      if (seen) {
        duplicate = true;
        return;
      }
      ctx.db.prepare(`INSERT INTO processed_webhook_events (event_id, event_type, processed_at)
                      VALUES (?, ?, ?)`).run(event.id, event.type, ctx.now);

      if (event.type === 'payment.captured' || event.type === 'payment.failed') {
        payment = event.payload?.payment ?? null;
        if (payment?.id && payment?.order_id) decidePaymentInner(ctx, payment);
      } else if (event.type === 'refund.processed') {
        const refund = event.payload?.refund ?? null;
        if (refund?.id) {
          inTransactionMarkRefund(ctx, refund, ctx.now);
        } else if (event.payload?.payment?.id) {
          inTransactionMarkRefund(ctx, { id: null, payment_id: event.payload.payment.id }, ctx.now);
        }
      }
    });
  } catch (err) {
    return { status: 500, body: { error: { code: 'INTERNAL', message: 'The webhook could not be processed.' } } };
  }

  if (payment?.id) await sendWrittenRefund(ctx, payment.id);
  if (duplicate && payment?.id) await sendWrittenRefund(ctx, payment.id);
  return { status: 200, body: { ok: true } };
}

function inTransactionMarkRefund(ctx, refund, now) {
  const row = refund.payment_id
    ? ctx.db.prepare('SELECT * FROM refunds WHERE payment_id = ?').get(refund.payment_id)
    : ctx.db.prepare('SELECT * FROM refunds WHERE refund_id = ?').get(refund.id);
  if (!row) return;
  ctx.db.prepare(`UPDATE refunds SET refund_id = COALESCE(?, refund_id), status = 'processed', processed_at = COALESCE(processed_at, ?)
                  WHERE payment_id = ?`).run(refund.id ?? row.refund_id, now, row.payment_id);
  const payment = ctx.db.prepare('SELECT hold_id FROM payments WHERE payment_id = ?').get(row.payment_id);
  if (payment) {
    ctx.db.prepare(`UPDATE holds SET state = 'refunded'
                    WHERE id = ? AND state = 'refund_pending'`).run(payment.hold_id);
  }
}

export async function handleReturn(ctx, query) {
  const orderId = typeof query.order_id === 'string' ? query.order_id : '';
  const paymentId = typeof query.payment_id === 'string' ? query.payment_id : '';
  if (!verifyReturnSignature(orderId, paymentId, query.signature, ctx.config.gateway.keySecret)) {
    return { status: 400, html: page({ title: 'Payment not verified', heading: 'We could not verify this payment',
      body: '<p>The return link was not valid.</p>', tone: 'error' }) };
  }

  let payment;
  try {
    payment = await ctx.gateway.fetchPayment(paymentId);
  } catch (err) {
    if (err instanceof GatewayError) {
      return { status: 502, html: page({ title: 'Refresh payment status', heading: 'Please refresh in a minute',
        body: '<p>We could not confirm the payment. Do not pay again.</p>', tone: 'info' }) };
    }
    throw err;
  }
  if (!payment || payment.order_id !== orderId) {
    return { status: 400, html: page({ title: 'Payment mismatch', heading: 'We could not verify this payment',
      body: '<p>This payment belongs to a different order.</p>', tone: 'error' }) };
  }

  const decision = decidePayment(ctx, payment);
  if (payment.status === 'captured') await sendWrittenRefund(ctx, payment.id);
  if (!decision) {
    return { status: 400, html: page({ title: 'Payment mismatch', heading: 'We could not verify this payment',
      body: '<p>This payment does not belong to an order made by this shop.</p>', tone: 'error' }) };
  }
  if (decision.status === 'failed') {
    const hold = getHold(ctx.db, decision.hold_id);
    const active = hold && effectiveState(hold, ctx.now) === 'held';
    return { status: 200, html: page({ title: 'Payment failed', heading: 'Your payment did not go through',
      body: `<p>${active ? 'Your slot hold is still active. You can try paying again.' : 'Your slot hold is no longer active.'}</p>`, tone: 'info' }) };
  }
  if (decision.decision === 'booked') {
    const ref = escapeHtml(decision.booking_ref);
    const hold = getHold(ctx.db, decision.hold_id);
    const slot = escapeHtml(hold?.slot_id ?? '');
    const amount = escapeHtml(new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })
      .format(decision.amount_paise / 100));
    return { status: 200, html: page({ title: 'Slot booked', heading: 'Your slot is booked',
      body: `<p>Booking reference: <strong>${ref}</strong></p><p>Slot: ${slot}</p><p>Amount: ${amount}</p><p><a href="/booking.html?ref=${encodeURIComponent(ref)}">View or cancel your booking</a></p>`, tone: 'ok' }) };
  }
  return { status: 200, html: page({ title: 'Refund started', heading: 'The slot could not be booked',
    body: '<p>A full refund has started and will return to the original payment method.</p>', tone: 'info' }) };
}

export function getBooking(ctx, ref) {
  const booking = ctx.db.prepare('SELECT * FROM bookings WHERE ref = ?').get(String(ref));
  if (!booking) throw new ApiError(404, 'NO_SUCH_BOOKING', 'There is no such booking.');
  const hold = getHold(ctx.db, booking.hold_id);
  const startsAt = slotStartMs(booking.slot_id);
  const refund = ctx.db.prepare('SELECT amount_paise, status FROM refunds WHERE payment_id = ?')
    .get(booking.payment_id);
  return {
    ref: booking.ref,
    slotId: booking.slot_id,
    amountPaise: booking.amount_paise,
    state: booking.state === 'confirmed' ? 'confirmed' : 'cancelled',
    startsAt: toIstIso(startsAt),
    canCancel: booking.state === 'confirmed' && startsAt - ctx.now >= 24 * 60 * 60 * 1000,
    refund: refund ? { amountPaise: refund.amount_paise, status: refund.status } : null,
  };
}

export async function cancelBooking(ctx, ref, body) {
  const booking = ctx.db.prepare('SELECT * FROM bookings WHERE ref = ?').get(String(ref));
  const phone = normalisePhone(body?.phone);
  if (!booking) throw new ApiError(404, 'NO_SUCH_BOOKING', 'There is no such booking.');
  const hold = getHold(ctx.db, booking.hold_id);
  if (!hold || phone !== hold.phone) {
    throw new ApiError(404, 'NO_SUCH_BOOKING', 'There is no such booking.');
  }

  if (booking.state === 'cancelled') {
    return { status: 200, body: { booking: getBooking(ctx, ref) } };
  }
  if (slotStartMs(booking.slot_id) - ctx.now < 24 * 60 * 60 * 1000) {
    throw new ApiError(422, 'TOO_LATE_TO_CANCEL', 'This booking is too close to its start time to cancel.');
  }

  inTransaction(ctx.db, () => {
    ctx.db.prepare(`UPDATE bookings SET state = 'cancelled', cancelled_at = ? WHERE ref = ? AND state = 'confirmed'`)
      .run(ctx.now, booking.ref);
    ctx.db.prepare(`UPDATE holds SET state = 'cancelled' WHERE id = ? AND state = 'booked'`).run(booking.hold_id);
    writeRefund(ctx.db, ctx.now, booking.payment_id, booking.hold_id, booking.amount_paise, `cancel-${booking.ref}`);
  });
  await sendWrittenRefund(ctx, booking.payment_id);
  return { status: 200, body: { booking: getBooking(ctx, ref) } };
}

