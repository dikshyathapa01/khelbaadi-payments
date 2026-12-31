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
import { ApiError } from './http.js';

const notWritten = (what) => new ApiError(501, 'NOT_WRITTEN', `${what} is not written yet.`);

/**
 * P2. POST /api/holds/:id/checkout
 * @returns {Promise<{ status: 200 | 201, body: { orderId: string, amountPaise: number, checkoutUrl: string } }>}
 * Throw ApiError for 404 NO_SUCH_HOLD, 409 HOLD_NOT_ACTIVE and 502 GATEWAY_UNAVAILABLE.
 */
export async function startCheckout(ctx, holdId) {
  throw notWritten('Checkout');
}

/**
 * P4. POST /webhooks/kaudi
 * @param {Buffer} rawBody  the body bytes exactly as received (check the signature on these)
 * @param {object} headers  request headers, lower-case names (x-kaudi-signature)
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function handleWebhook(ctx, rawBody, headers) {
  throw notWritten('The webhook');
}

/**
 * P8. GET /pay/return?order_id=&payment_id=&status=&signature=
 * @param {object} query  the query parameters as plain strings
 * @returns {Promise<{ status: number, html: string }>}  build html with page() from src/pages.js
 */
export async function handleReturn(ctx, query) {
  throw notWritten('The return page');
}

/**
 * P9. GET /api/bookings/:ref
 * @returns {{ ref, slotId, amountPaise, state: 'confirmed' | 'cancelled', startsAt, canCancel, refund: null | { amountPaise, status } }}
 * Throw ApiError 404 NO_SUCH_BOOKING for an unknown reference.
 */
export function getBooking(ctx, ref) {
  throw notWritten('The booking view');
}

/**
 * P7. POST /api/bookings/:ref/cancel  with body { phone }
 * @returns {Promise<{ status: 200, body: { booking: <the same shape as getBooking> } }>}
 * Throw ApiError 404 NO_SUCH_BOOKING or 422 TOO_LATE_TO_CANCEL.
 */
export async function cancelBooking(ctx, ref, body) {
  throw notWritten('Cancelling');
}

// A plan that works (you may organise it differently):
//  - one synchronous function that decides a payment inside inTransaction() (P5) and returns what
//    to do next; both handleWebhook and handleReturn call it;
//  - one async function that sends a written-down refund to Kaudi with its Idempotency-Key (P6);
//  - startCheckout retries createOrder with the same receipt (P10).
