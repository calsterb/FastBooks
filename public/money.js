// Shared by the server and the browser. All money is integer cents.
// Quantities are integer thousandths; tax rates are integer thousandths of a percent.

export const MAX_QTY = 100_000_000; // 100,000.000
export const MAX_CENTS = 50_000_000; // $500,000.00 per unit (keeps qty * rate exact)

// Parse a typed decimal exactly. Returns an integer scaled by 10^places, or null if invalid.
export function parseDecimal(text, places) {
  const s = String(text ?? '').trim().replace(/^(-?)\$/, '$1').replace(/^(-?)\$?(\d{1,3}(,\d{3})+)(?=\.|$)/, (_, sign, n) => sign + n.replaceAll(',', ''));
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const frac = m[3] ?? '';
  if (frac.length > places && /[1-9]/.test(frac.slice(places))) return null;
  const n = Number((m[2] || '0') + frac.slice(0, places).padEnd(places, '0'));
  if (!Number.isSafeInteger(n)) return null;
  return m[1] && n ? -n : n;
}

// Integer division rounding half away from zero.
export function divRound(n, d) {
  const q = Math.floor((Math.abs(n) + d / 2) / d);
  return n < 0 && q ? -q : q;
}

export const lineAmount = (qty, rate) => divRound(qty * rate, 1000);

export function invoiceTotals(items, taxRate) {
  let subtotal = 0, taxable = 0;
  for (const it of items) {
    const a = lineAmount(it.qty, it.rate);
    subtotal += a;
    if (it.taxable) taxable += a;
  }
  // Number() could lose precision on huge values, so multiply as BigInt.
  const p = BigInt(Math.max(taxable, 0)) * BigInt(taxRate);
  const tax = Number((p + 50000n) / 100000n);
  return { subtotal, tax, total: subtotal + tax };
}

export function fmtMoney(cents) {
  const a = Math.abs(cents);
  return (cents < 0 ? '-' : '') + '$' + Math.floor(a / 100).toLocaleString('en-US') + '.' + String(a % 100).padStart(2, '0');
}

// Scaled integer -> shortest plain decimal, e.g. 2500 (places 3) -> "2.5"
export function fmtDecimal(n, places) {
  const a = String(Math.abs(n)).padStart(places + 1, '0');
  const frac = a.slice(-places).replace(/0+$/, '');
  return (n < 0 ? '-' : '') + a.slice(0, -places) + (frac ? '.' + frac : '');
}
export const centsInput = (n) => (n < 0 ? '-' : '') + Math.floor(Math.abs(n) / 100) + '.' + String(Math.abs(n) % 100).padStart(2, '0');

// Hours as integer thousandths. Accepts "1.5" or "1:30".
export function parseHours(text) {
  const m = /^\s*(\d{1,4}):([0-5]\d)\s*$/.exec(String(text ?? ''));
  if (m) return Number(m[1]) * 1000 + Math.round(Number(m[2]) * 1000 / 60);
  return parseDecimal(text, 3);
}

export function monthName(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
}

export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
}
