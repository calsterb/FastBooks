// The printable invoice. Used for both the on-screen preview and the PDF.
import { fmtMoney, fmtDecimal, fmtDate } from '../public/money.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const lines = (...parts) => parts.filter(Boolean).map(esc).join('<br>').replaceAll('\n', '<br>');

export function invoiceHtml(inv) {
  const { from, to } = inv;
  const stamp = { draft: 'DRAFT', void: 'VOID', paid: 'PAID' }[inv.state];
  const due = inv.total - inv.paid;
  const taxed = inv.tax !== 0;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invoice ${esc(inv.number)}</title><style>
@page { size: Letter; margin: 0.65in; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.45 "Segoe UI", system-ui, sans-serif; color: #1c2420; background: #fff; margin: 0; }
@media screen { body { max-width: 8.5in; margin: 0 auto; padding: 0.65in; } }
header { display: flex; justify-content: space-between; gap: 24pt; align-items: flex-start; }
.logo { max-height: 60pt; max-width: 200pt; display: block; margin-bottom: 8pt; }
.biz { font-size: 15pt; font-weight: 650; line-height: 1.25; }
.muted { color: #5c6762; }
h1 { font-size: 22pt; font-weight: 300; margin: 0; text-align: right; line-height: 1.1; }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.stamp { display: inline-block; border: 1.5pt solid #1f5c46; color: #1f5c46; font-weight: 700; letter-spacing: .08em; padding: 1pt 8pt; margin-top: 6pt; }
.stamp.VOID { border-color: #a32525; color: #a32525; } .stamp.DRAFT { border-color: #777; color: #666; }
.meta { display: grid; grid-template-columns: 1fr 1fr auto; gap: 24pt; margin: 26pt 0 20pt; }
.label { font-size: 8.5pt; color: #5c6762; margin-bottom: 2pt; }
.facts { align-self: start; } .facts td { padding: 0 0 2pt; } .facts td + td { padding-left: 14pt; text-align: right; }
table { border-collapse: collapse; }
.items { width: 100%; }
.items th { text-align: left; font-size: 8.5pt; font-weight: 600; color: #5c6762; border-bottom: 1.5pt solid #1f5c46; padding: 5pt 6pt; }
.items th.num { text-align: right; }
.items td { padding: 7pt 6pt; border-bottom: .5pt solid #d8deda; vertical-align: top; }
.items tr { break-inside: avoid; }
.items td:first-child, .items th:first-child { padding-left: 0; } .items td:last-child, .items th:last-child { padding-right: 0; }
.desc { white-space: pre-line; overflow-wrap: anywhere; }
.totals { margin: 12pt 0 0 auto; min-width: 2.7in; break-inside: avoid; }
.totals td { padding: 3pt 0; }
.totals .grand td { border-top: 1.5pt solid #1f5c46; font-size: 13pt; font-weight: 650; padding-top: 7pt; }
.foot { margin-top: 26pt; display: grid; gap: 14pt; break-inside: avoid; }
.foot p { margin: 0; white-space: pre-line; }
</style></head><body>
<header><div>${from.logo ? `<img class="logo" alt="" src="${esc(from.logo)}">` : ''}
<div class="biz">${esc(from.business_name || from.owner || 'Your business name')}</div>
<div class="muted">${lines(from.business_name ? from.owner : '', from.address, from.phone, from.email, from.license ? 'License ' + from.license : '')}</div></div>
<div style="text-align:right"><h1>Invoice</h1><div class="muted">${esc(inv.number)}</div>${stamp ? `<div class="stamp ${stamp}">${stamp}</div>` : ''}</div></header>
<section class="meta">
<div><div class="label">Bill to</div><strong>${esc(to.name)}</strong><br>${lines(to.contact, to.address, to.email)}</div>
<div>${to.job ? `<div class="label">Job</div><strong>${esc(to.job.name)}</strong><br>${lines(to.job.address)}` : ''}</div>
<table class="facts"><tr><td class="muted">Invoice date</td><td>${fmtDate(inv.issue_date)}</td></tr>
<tr><td class="muted">Due date</td><td>${fmtDate(inv.due_date)}</td></tr>${inv.po ? `<tr><td class="muted">PO number</td><td>${esc(inv.po)}</td></tr>` : ''}</table>
</section>
<table class="items"><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead><tbody>
${inv.items.map((i) => `<tr><td class="desc">${esc(i.description)}${taxed && i.taxable ? ' <span class="muted">(taxable)</span>' : ''}</td><td class="num">${fmtDecimal(i.qty, 3)} ${esc(i.unit)}</td><td class="num">${fmtMoney(i.rate)}</td><td class="num">${fmtMoney(i.amount)}</td></tr>`).join('\n')}
</tbody></table>
<table class="totals"><tr><td>Subtotal</td><td class="num">${fmtMoney(inv.subtotal)}</td></tr>
${taxed ? `<tr><td>Sales tax (${fmtDecimal(inv.tax_rate, 3)}%)</td><td class="num">${fmtMoney(inv.tax)}</td></tr>` : ''}
${inv.paid ? `<tr><td>Total</td><td class="num">${fmtMoney(inv.total)}</td></tr><tr><td>Paid</td><td class="num">${fmtMoney(-inv.paid)}</td></tr>` : ''}
<tr class="grand"><td>${inv.state === 'void' ? 'Total' : 'Amount due'}</td><td class="num">${fmtMoney(inv.state === 'void' ? inv.total : due)}</td></tr></table>
<section class="foot">${inv.notes ? `<div><div class="label">Notes</div><p>${esc(inv.notes)}</p></div>` : ''}
${from.payment_info ? `<div><div class="label">How to pay</div><p>${esc(from.payment_info)}</p></div>` : ''}</section>
</body></html>`;
}
