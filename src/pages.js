// Small server-rendered pages (the payment return page). Use page() so every page looks the same.
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** A whole HTML page. `body` is trusted HTML: escape every value you put into it with escapeHtml(). */
export function page({ title, heading, body, tone = 'info' }) {
  const colour = { ok: '#1d6b4f', error: '#b42318', info: '#5b3fa6' }[tone] ?? '#5b3fa6';
  return `<!doctype html>
<html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - Khelbaadi Turfs (fictional)</title>
<link rel="stylesheet" href="/style.css"></head>
<body><header class="top"><p class="brand">Khelbaadi Turfs <span>(fictional)</span></p></header>
<main class="result" style="border-top: 6px solid ${colour}"><h1>${escapeHtml(heading)}</h1>${body}
<p><a href="/">Back to booking</a></p></main></body></html>`;
}
