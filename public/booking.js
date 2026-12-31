// "Your booking" page: look a booking up by its reference and cancel it (rules P7 and P9).
// YOUR WORK: finish render(), show() and the cancel form. The page is public/booking.html.
import { formatHour, formatRupees } from './format.js';

const $ = (id) => document.getElementById(id);
const els = {
  findForm: $('find-form'), ref: $('ref'), findError: $('find-error'),
  booking: $('booking'), bRef: $('b-ref'), bSlot: $('b-slot'), bAmount: $('b-amount'), bState: $('b-state'),
  bRefund: $('b-refund'), bRule: $('b-rule'), cancelForm: $('cancel-form'), phone: $('phone'),
  cancelBtn: $('cancel-btn'), cancelError: $('cancel-error'),
};

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

/** 'VN-C1-2026-12-19-18' -> 'VN-C1, 2026-12-19, 6 pm - 7 pm' */
function describeSlot(slotId) {
  const m = /^([A-Z]+-[A-Z]\d)-(\d{4}-\d{2}-\d{2})-(\d{2})$/.exec(slotId);
  if (!m) return slotId;
  const h = Number(m[3]);
  const hh = (n) => `${String(n).padStart(2, '0')}:00`;
  return `${m[1]}, ${m[2]}, ${formatHour(hh(h))} - ${formatHour(hh(h + 1))}`;
}

// TODO render(booking): fill b-ref, b-slot, b-amount (formatRupees), b-state ('Confirmed' or
// 'Cancelled') and b-refund ('None', or the amount and whether it is started or done). Show the
// cancel form only when booking.canCancel is true; otherwise explain why in b-rule. Then unhide #booking.
function render(booking) {
  els.bRef.textContent = booking.ref;
  els.bSlot.textContent = describeSlot(booking.slotId);
  els.bAmount.textContent = formatRupees(booking.amountPaise);
  els.bState.textContent = booking.state === 'confirmed' ? 'Confirmed' : 'Cancelled';
  els.bRefund.textContent = !booking.refund
    ? 'None'
    : `${formatRupees(booking.refund.amountPaise)} - ${booking.refund.status === 'processed' ? 'Refund done' : 'Refund started'}`;

  if (booking.state === 'confirmed' && booking.canCancel) {
    els.cancelForm.hidden = false;
    els.bRule.textContent = 'You can cancel this booking for a full refund.';
  } else if (booking.state === 'confirmed') {
    els.cancelForm.hidden = true;
    els.bRule.textContent = 'This booking can no longer be cancelled (it starts in less than 24 hours).';
  } else {
    els.cancelForm.hidden = true;
    els.bRule.textContent = 'This booking is already cancelled.';
  }
  els.booking.hidden = false;
}

// TODO show(ref): GET /api/bookings/:ref and render it. For 404 show a friendly message in
// #find-error and hide #booking. Put ?ref=... in the address bar (history.replaceState) so the
// page can be refreshed or shared.
async function show(ref) {
  els.findError.textContent = '';
  els.booking.hidden = true;
  try {
    const booking = await api('GET', `/api/bookings/${encodeURIComponent(ref)}`);
    history.replaceState(null, '', `?ref=${encodeURIComponent(ref)}`);
    render(booking);
  } catch (err) {
    els.findError.textContent = err.code === 'NO_SUCH_BOOKING'
      ? 'We could not find that booking reference.'
      : err.message;
  }
}

els.findForm.addEventListener('submit', (event) => {
  event.preventDefault();
  show(els.ref.value.trim().toUpperCase());
});

// TODO the cancel form: ask the customer to confirm, POST /api/bookings/:ref/cancel with
// { phone }, then render(result.booking). Show errors (wrong phone, too late) in #cancel-error and
// disable the button while the request runs.
els.cancelForm.addEventListener('submit', (event) => {
  event.preventDefault();
  els.cancelError.textContent = '';
  els.cancelBtn.disabled = true;
  api('POST', `/api/bookings/${encodeURIComponent(els.bRef.textContent)}/cancel`, { phone: els.phone.value })
    .then((result) => render(result.booking))
    .catch((err) => {
      els.cancelError.textContent = err.message;
    })
    .finally(() => {
      els.cancelBtn.disabled = false;
    });
});

const wanted = new URLSearchParams(location.search).get('ref');
if (wanted) {
  els.ref.value = wanted;
  show(wanted);
}
