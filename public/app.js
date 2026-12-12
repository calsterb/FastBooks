import { parseHours, monthName, parseDecimal, lineAmount, invoiceTotals, fmtMoney as $, fmtDecimal, centsInput, localDate, addDays, fmtDate } from '/money.js';

// ---- small helpers ----
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join('') : v === false || v == null ? '' : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const html = (p, ...v) => new Raw(p.reduce((a, s, i) => a + esc(v[i - 1]) + s)); // every value is escaped
const q = (s, el = document) => el.querySelector(s);
const main = q('#main'), dialog = q('#dialog');
const METHODS = ['Check', 'Cash', 'Bank transfer', 'Card', 'Zelle', 'Venmo', 'PayPal', 'Other'];
const STATES = { draft: 'Draft', sent: 'Sent', partial: 'Partly paid', overdue: 'Overdue', paid: 'Paid', void: 'Void', writeoff: 'Written off' };
const badge = (s) => html`<span class="badge ${s}">${STATES[s]}</span>`;
const money = (n) => html`<span class="${n < 0 ? 'neg' : ''}">${$(n)}</span>`;

async function api(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method, headers: { 'x-fastbooks': '1', ...headers },
      body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch { throw new Error('FastBooks is not running. Start it again with FastBooks.cmd.'); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
let S; // everything except invoice line items and reports
const load = async () => { S = await api('GET', '/state'); };

let toastTimer;
function toast(msg) {
  const t = q('#toast');
  t.textContent = msg;
  t.className = 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 4500);
}
const attempt = async (fn) => { try { return await fn(); } catch (e) { toast(e.message); } };
const go = (h) => { if (location.hash === h) render(); else location.hash = h; };

// ---- dialogs ----
// field: {k, label, type, options, required, wide, hint, list}
function fieldHtml(f, v) {
  const val = v ?? f.def ?? '';
  const attrs = html`name="${f.k}" ${f.required ? html`required` : ''}`;
  const shown = val === '' ? '' : f.type === 'money' ? centsInput(val) : f.type === 'pct' || f.type === 'hours' ? fmtDecimal(val, 3) : f.type === 'decimal' ? fmtDecimal(val, f.places) : val;
  if (f.type === 'check') return html`<label class="checkrow ${f.cls ?? ''}"><input type="checkbox" name="${f.k}" ${val ? html`checked` : ''}> ${f.label}</label>`;
  const input = f.type === 'select' ? html`<select ${attrs}>${f.options.map(([id, n]) => html`<option value="${id}" ${String(id) === String(val) ? html`selected` : ''}>${n}</option>`)}</select>`
    : f.type === 'textarea' ? html`<textarea ${attrs}>${val}</textarea>`
    : f.type === 'file' ? html`<input type="file" ${attrs} accept="${f.accept}">`
    : html`<input type="${f.type === 'date' || f.type === 'email' ? f.type : 'text'}" ${['money', 'int', 'pct', 'hours', 'decimal'].includes(f.type) ? html`inputmode="decimal"` : ''} ${f.list ? html`list="dl-${f.k}"` : ''} ${attrs} value="${shown}">`;
  return html`<label class="${f.wide ? 'wide' : ''} ${f.cls ?? ''}">${f.label}${input}${f.list ? html`<datalist id="dl-${f.k}">${f.list.map((x) => html`<option value="${x}">`)}</datalist>` : ''}${f.hint ? html`<div class="hint">${f.hint}</div>` : ''}</label>`;
}
function readForm(form, fields) {
  const out = {};
  for (const f of fields) {
    const el = form.elements[f.k], v = el.value;
    if (f.type === 'file') out[f.k] = el.files[0] ?? null;
    else if (f.type === 'check') out[f.k] = el.checked ? 1 : 0;
    else if (f.type === 'decimal') {
      out[f.k] = parseDecimal(v, f.places);
      if (out[f.k] === null || out[f.k] < 0) { el.focus(); throw new Error(`${f.label}: enter a number like ${f.example ?? '12.5'}.`); }
    }
    else if (f.type === 'hours') {
      out[f.k] = parseHours(v);
      if (!(out[f.k] > 0)) { el.focus(); throw new Error(`${f.label}: enter a number like 1.5 or 1:30.`); }
    }
    else if (f.type === 'money' || f.type === 'pct' || f.type === 'int') {
      out[f.k] = parseDecimal(v, f.type === 'money' ? 2 : f.type === 'pct' ? 3 : 0);
      if (out[f.k] === null) { el.focus(); throw new Error(`${f.label}: enter a number${f.type === 'money' ? ' like 125.50' : ''}.`); }
    } else if (f.type === 'select' && f.id) out[f.k] = v ? Number(v) : null;
    else out[f.k] = v;
  }
  return out;
}
function openForm({ title, fields, values = {}, save, remove, extra = '', saveLabel = 'Save' }) {
  dialog.innerHTML = html`<form novalidate><h2>${title}</h2><div class="form">${fields.map((f) => fieldHtml(f, values?.[f.k]))}</div>${extra}
    <div class="err" role="alert"></div><div class="actions">${remove ? html`<button type="button" class="danger left" data-x="remove">Delete</button>` : ''}
    <button type="button" data-x="cancel">Cancel</button><button class="primary">${saveLabel}</button></div></form>`;
  const form = q('form', dialog), err = q('.err', dialog);
  const guard = async (fn) => {
    const b = [...form.querySelectorAll('button')];
    b.forEach((x) => (x.disabled = true));
    try { await fn(); dialog.close(); } catch (e) { err.textContent = e.message; } finally { b.forEach((x) => (x.disabled = false)); }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    guard(async () => {
      for (const f of fields) if (f.required && !form.elements[f.k].value.trim()) { form.elements[f.k].focus(); throw new Error(`${f.label} is required.`); }
      await save(readForm(form, fields));
      toast('Saved');
    });
  };
  q('[data-x=cancel]', form).onclick = () => dialog.close();
  if (remove) q('[data-x=remove]', form).onclick = (e) => {
    if (e.target.dataset.sure) return guard(async () => { await remove(); toast('Deleted'); });
    e.target.dataset.sure = '1';
    e.target.textContent = 'Click again to confirm';
  };
  dialog.showModal();
}
function confirmBox(title, text, label) {
  return new Promise((resolve) => {
    dialog.innerHTML = html`<h2>${title}</h2><p>${text}</p><div class="actions"><button data-x="no">Cancel</button><button class="primary" data-x="yes">${label}</button></div>`;
    dialog.onclose = () => { dialog.onclose = null; resolve(dialog.returnValue === 'yes'); };
    dialog.returnValue = '';
    q('[data-x=no]', dialog).onclick = () => dialog.close('no');
    q('[data-x=yes]', dialog).onclick = () => dialog.close('yes');
    dialog.showModal();
  });
}
const saved = async (after) => { await load(); if (after) after(); else render(); };
const upsert = async (path, old, v, after) => {
  const { id } = await api(old ? 'PUT' : 'POST', path + (old ? '/' + old.id : ''), v);
  await saved(after && (() => after(id)));
};

function clientForm(c, after) {
  openForm({
    title: c ? 'Edit client' : 'New client', values: c,
    fields: [
      { k: 'name', label: 'Name', required: true, wide: true }, { k: 'contact', label: 'Contact person' }, { k: 'phone', label: 'Phone' },
      { k: 'email', label: 'Email', type: 'email' }, { k: 'rate', label: 'Hourly rate', type: 'money', def: 0, hint: 'Starting rate for logged hours.' },
      { k: 'address', label: 'Billing address', type: 'textarea', wide: true }, { k: 'notes', label: 'Private notes', type: 'textarea', wide: true },
    ],
    save: (v) => upsert('/clients', c, v, after),
    remove: c && (async () => { await api('DELETE', '/clients/' + c.id); await load(); go('#/clients'); }),
  });
}
function jobForm(j, after, client_id) {
  if (!S.clients.length) return toast('Add a client first.');
  openForm({
    title: j ? 'Edit job' : 'New job', values: j ?? { client_id },
    fields: [
      { k: 'name', label: 'Job name', required: true, wide: true },
      { k: 'client_id', label: 'Client', type: 'select', id: true, options: S.clients.map((c) => [c.id, c.name]) },
      { k: 'status', label: 'Status', type: 'select', options: [['active', 'Active'], ['done', 'Done']] },
      { k: 'address', label: 'Job site address', type: 'textarea', wide: true }, { k: 'notes', label: 'Private notes', type: 'textarea', wide: true },
    ],
    save: (v) => upsert('/jobs', j, v, after),
    remove: j && (async () => { await api('DELETE', '/jobs/' + j.id); await saved(); }),
  });
}
function categoryForm(c) {
  openForm({
    title: c ? 'Edit category' : 'New category', values: c,
    fields: [{ k: 'name', label: 'Name', required: true, wide: true }, { k: 'line', label: 'Schedule C line' }, { k: 'deductible_pct', label: 'Deductible %', type: 'int', def: 100 }],
    save: (v) => upsert('/categories', c, v),
    remove: c && (async () => { await api('DELETE', '/categories/' + c.id); await saved(); }),
  });
}
function bucketForm(b, after) {
  openForm({
    title: b ? 'Edit bucket' : 'New bucket', values: b,
    fields: [{ k: 'name', label: 'Name', required: true, wide: true, hint: b ? 'Renaming also renames hours not billed yet. Billed hours and invoices keep the old name.' : 'For example Development, Meetings, Support or Travel.' }],
    save: (v) => upsert('/buckets', b, v, after),
    remove: b && (async () => { await api('DELETE', '/buckets/' + b.id); await saved(); }),
  });
}
function expenseForm(e) {
  const jobs = S.jobs.filter((j) => j.status === 'active' || j.id === e?.job_id);
  const fields = [
    { k: 'date', label: 'Date', type: 'date', required: true, def: localDate() }, { k: 'amount', label: 'Amount', type: 'money', required: true, hint: 'Use a minus sign for a refund.' },
    { k: 'vendor', label: 'Vendor', required: true, list: [...new Set(S.expenses.map((x) => x.vendor))] },
    { k: 'category_id', label: 'Category', type: 'select', id: true, required: true, options: [['', 'Choose…'], ...S.categories.map((c) => [c.id, c.name])] },
    { k: 'job_id', label: 'Job', type: 'select', id: true, options: [['', 'None'], ...jobs.map((j) => [j.id, `${j.name} (${j.client})`])] },
    { k: 'method', label: 'Paid with', list: [...new Set([...METHODS, ...S.expenses.map((x) => x.method)])].filter(Boolean) },
    { k: 'notes', label: 'Notes', type: 'textarea', wide: true },
    { k: 'file', label: e?.receipt ? 'Replace receipt' : 'Receipt (photo or PDF)', type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.webp', wide: true },
  ];
  // If the expense saves but its receipt is rejected, saving again must update rather than duplicate.
  let id = e?.id;
  openForm({
    title: e ? 'Edit expense' : 'New expense', values: e, fields,
    extra: e?.receipt ? html`<p class="small" style="margin-top:10px"><a href="/receipts/${e.id}" target="_blank">View receipt: ${e.receipt_name}</a></p>` : '',
    save: async ({ file, ...v }) => {
      if (id) await api('PUT', '/expenses/' + id, v);
      else id = (await api('POST', '/expenses', v)).id;
      try {
        if (file) await api('PUT', `/expenses/${id}/receipt`, file, { 'x-file-name': encodeURIComponent(file.name) })
          .catch((x) => { throw new Error(`The expense is saved, but the receipt was not: ${x.message}`); });
      } finally { await saved(); }
    },
    remove: e && (async () => { await api('DELETE', '/expenses/' + e.id); await saved(); }),
  });
}

// Saves a record, then its attached file. If the file is rejected, the record is already saved,
// so the returned id lets a second Save update it instead of adding a duplicate.
async function saveRecord(path, id, v, file, fileUrl, label) {
  if (id) await api('PUT', `${path}/${id}`, v);
  else id = (await api('POST', path, v)).id;
  if (file) await api('PUT', fileUrl(id), file, { 'x-file-name': encodeURIComponent(file.name) })
    .catch((x) => { throw Object.assign(new Error(`The ${label} is saved, but the file was not: ${x.message}`), { id }); });
  return id;
}
const DOC_ACCEPT = '.pdf,.docx,.jpg,.jpeg,.png,.webp';
const fileLink = (href, name) => html`<a href="${href}" target="_blank">${name}</a>`;

function contractForm(k, clientId) {
  const cid = k?.client_id ?? clientId ?? (S.clients.length === 1 ? S.clients[0].id : '');
  const fields = [
    { k: 'title', label: 'Title', required: true, wide: true, hint: 'For example: Consulting agreement, SOW #2, Amendment 1' },
    { k: 'client_id', label: 'Client', type: 'select', id: true, required: true, options: [['', 'Choose…'], ...S.clients.map((c) => [c.id, c.name])] },
    { k: 'job_id', label: 'Job', type: 'select', id: true, options: jobChoices(cid, k?.job_id) },
    { k: 'signed', label: 'Date signed', type: 'date' }, { k: 'start_date', label: 'Start date', type: 'date' },
    { k: 'end_date', label: 'End date', type: 'date', hint: 'Leave blank if it has no end date.' },
    { k: 'notes', label: 'Notes', type: 'textarea', wide: true, hint: 'Rates, bonus milestones, payment terms, renewal or notice periods' },
    { k: 'file', label: k?.file ? 'Replace file' : 'Contract file (PDF, Word or picture)', type: 'file', accept: DOC_ACCEPT, wide: true },
  ];
  let id = k?.id;
  openForm({
    title: k ? 'Edit contract' : 'New contract', values: { client_id: cid, ...k }, fields,
    extra: k?.file ? html`<p class="small" style="margin-top:10px">Stored file: ${fileLink(`/documents/contracts/${k.id}`, k.file_name)}</p>` : '',
    save: async ({ file, ...v }) => {
      try { id = await saveRecord('/contracts', id, v, file, (x) => `/contracts/${x}/file`, 'contract'); } catch (e) { id = e.id ?? id; throw e; } finally { await saved(); }
    },
    remove: k && (async () => { await api('DELETE', '/contracts/' + k.id); await saved(); }),
  });
  const f = q('form', dialog).elements;
  f.client_id.addEventListener('input', () => { f.job_id.innerHTML = html`${jobChoices(f.client_id.value).map(([v, n]) => html`<option value="${v}">${n}</option>`)}`; });
}
const contractState = (k) => (k.end_date && k.end_date < localDate() ? html`<span class="badge">Ended</span>` : k.start_date && k.start_date > localDate() ? html`<span class="badge sent">Not started</span>` : html`<span class="badge paid">Active</span>`);
const contractTable = (rows, empty, showClient = true) => rows.length ? html`<table><thead><tr><th>Contract</th>${showClient ? html`<th>Client</th>` : ''}<th class="sm-hide">Signed</th><th class="sm-hide">Term</th><th>Status</th><th>File</th></tr></thead><tbody>${rows.map((k) => html`<tr data-act="editContract" data-id="${k.id}"><td><button class="link">${k.title}</button>${k.job ? html`<div class="small muted">${k.job}</div>` : ''}</td>${showClient ? html`<td>${k.client}</td>` : ''}<td class="nowrap sm-hide">${k.signed ? fmtDate(k.signed) : '–'}</td><td class="nowrap sm-hide">${k.start_date || k.end_date ? `${k.start_date ? fmtDate(k.start_date) : '…'} – ${k.end_date ? fmtDate(k.end_date) : 'no end date'}` : '–'}</td><td>${contractState(k)}</td><td>${k.file ? fileLink(`/documents/contracts/${k.id}`, 'View') : html`<span class="muted">None</span>`}</td></tr>`)}</tbody></table>` : html`<div class="empty">${empty}</div>`;
const editContract = (el) => contractForm(S.contracts.find((k) => k.id === +el.dataset.id));
function contractsPage() {
  acts.newContract = () => contractForm();
  acts.editContract = editContract;
  acts.newClient = () => clientForm();
  if (!S.clients.length) return html`<div class="head"><h1>Contracts</h1></div><div class="card"><p>Add a client before storing their contracts.</p><button class="primary" data-act="newClient">New client</button></div>`;
  return html`<div class="head"><h1>Contracts</h1><button class="primary" data-act="newContract">New contract</button></div>
  <div class="card flush">${contractTable(S.contracts, 'No contracts yet. Store each signed agreement here with its PDF.')}</div>
  <p class="muted small">Files are kept in the FastBooks data folder on this PC. Include it when you copy your data to another drive.</p>`;
}

function incomeForm(o) {
  const fields = [
    { k: 'date', label: 'Date received', type: 'date', required: true, def: localDate() }, { k: 'amount', label: 'Amount', type: 'money', required: true },
    { k: 'description', label: 'Description', required: true, wide: true, hint: 'For example: Milestone bonus – Phase 2 launch' },
    { k: 'client_id', label: 'From client', type: 'select', id: true, options: [['', 'None'], ...S.clients.map((c) => [c.id, c.name])] },
    { k: 'job_id', label: 'Job', type: 'select', id: true, options: jobChoices(o?.client_id, o?.job_id) },
    { k: 'method', label: 'Paid by', list: METHODS }, { k: 'reference', label: 'Check or reference number' },
    { k: 'notes', label: 'Private notes', type: 'textarea', wide: true, hint: 'e.g. which contract clause the bonus comes from' },
    { k: 'file', label: o?.file ? 'Replace proof' : 'Proof (PDF, Word or picture)', type: 'file', accept: DOC_ACCEPT, wide: true, hint: 'e.g. the email confirming the bonus, saved as a PDF' },
  ];
  let id = o?.id;
  openForm({
    title: o ? 'Edit income' : 'Record income', values: o, fields,
    extra: o?.file ? html`<p class="small" style="margin-top:10px">Stored proof: ${fileLink(`/documents/income/${o.id}`, o.file_name)}</p>` : '',
    save: async ({ file, ...v }) => {
      try { id = await saveRecord('/income', id, v, file, (x) => `/income/${x}/file`, 'income'); } catch (e) { id = e.id ?? id; throw e; } finally { await saved(); }
    },
    remove: o && (async () => { await api('DELETE', '/income/' + o.id); await saved(); }),
  });
  const f = q('form', dialog).elements;
  f.client_id.addEventListener('input', () => { f.job_id.innerHTML = html`${jobChoices(f.client_id.value).map(([v, n]) => html`<option value="${v}">${n}</option>`)}`; });
}
const incomeTable = (rows, empty) => rows.length ? html`<table><thead><tr><th>Date</th><th>Description</th><th class="sm-hide">Client</th><th class="sm-hide">Paid by</th><th class="num">Amount</th></tr></thead><tbody>${rows.map((o) => html`<tr data-act="editIncome" data-id="${o.id}"><td class="nowrap">${fmtDate(o.date)}</td><td><button class="link">${o.description}</button>${o.file ? html`<div class="small">${fileLink(`/documents/income/${o.id}`, 'View proof')}</div>` : ''}</td><td class="sm-hide">${o.client ?? html`<span class="muted">None</span>`}${o.job ? html`<div class="small muted">${o.job}</div>` : ''}</td><td class="sm-hide">${[o.method, o.reference].filter(Boolean).join(' ')}</td><td class="num">${$(o.amount)}</td></tr>`)}</tbody>
  <tfoot><tr><td colspan="2">Total</td><td class="sm-hide" colspan="2"></td><td class="num">${$(rows.reduce((n, o) => n + o.amount, 0))}</td></tr></tfoot></table>` : html`<div class="empty">${empty}</div>`;
const editIncome = (el) => incomeForm(S.income.find((o) => o.id === +el.dataset.id));

// ---- shared tables ----
const invoiceTable = (rows, empty) => rows.length ? html`<table><thead><tr><th>Number</th><th>Client</th><th class="sm-hide">Date</th><th class="sm-hide">Due</th><th class="sm-hide">Status</th><th class="num sm-hide">Total</th><th class="num">Balance</th></tr></thead><tbody>
  ${rows.map((i) => html`<tr data-href="#/invoices/${i.id}"><td class="nowrap"><a href="#/invoices/${i.id}">${i.number}</a><div class="small muted sm-only">Due ${fmtDate(i.due_date)}</div></td><td>${i.client}${i.job ? html`<div class="small muted">${i.job}</div>` : ''}<div class="sm-only">${badge(i.state)}</div></td><td class="nowrap sm-hide">${fmtDate(i.issue_date)}</td><td class="nowrap sm-hide">${fmtDate(i.due_date)}</td><td class="sm-hide">${badge(i.state)}</td><td class="num sm-hide">${$(i.total)}</td><td class="num">${i.balance ? $(i.balance) : '–'}</td></tr>`)}</tbody></table>` : html`<div class="empty">${empty}</div>`;

// ---- chart: income vs expenses by month ----
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function chart(months) {
  const W = 1000, H = 230, L = 62, B = 26, T = 10;
  const all = months.flatMap((m) => [m.income, m.expenses]);
  const hi = Math.max(...all, 0), lo = Math.min(...all, 0);
  const raw = Math.max((hi - lo) / 4, 2500), mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw);
  const top = Math.max(Math.ceil(hi / step), 1) * step, bot = Math.floor(lo / step) * step;
  const y = (v) => T + (H - T - B) * (top - v) / (top - bot);
  const ticks = Array.from({ length: Math.round((top - bot) / step) + 1 }, (_, i) => bot + i * step);
  const tick = (c) => { const a = Math.abs(c) / 100; return (c < 0 ? '-' : '') + '$' + (top >= 1e6 ? +(a / 1000).toFixed(1) + (a ? 'K' : '') : a.toLocaleString('en-US')); };
  const slot = (W - L) / 12, bw = Math.min(24, slot / 3);
  const bar = (x, v, cls) => {
    if (!v) return '';
    const y0 = y(0), y1 = y(v), r = Math.min(4, Math.abs(y1 - y0)), s = v > 0 ? -1 : 1;
    return html`<path class="${cls}" d="M${x} ${y0}V${y1 - s * r}Q${x} ${y1} ${x + r} ${y1}H${x + bw - r}Q${x + bw} ${y1} ${x + bw} ${y1 - s * r}V${y0}Z"/>`;
  };
  return html`<div class="legend"><span><i class="key k1"></i>Income</span><span><i class="key k2"></i>Expenses</span></div>
  <svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Income and expenses by month">
  ${months.map((m, i) => html`<g tabindex="0" role="img" aria-label="${MONTHS[i]}: income ${$(m.income)}, expenses ${$(m.expenses)}" data-tip="${MONTHS[i]}|${$(m.income)}|${$(m.expenses)}"><rect class="hit" x="${L + i * slot}" y="${T}" width="${slot}" height="${H - T}"/></g>`)}
  <g pointer-events="none">${ticks.map((t) => html`<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${tick(t)}</text>`)}
  ${months.map((m, i) => { const c = L + (i + 0.5) * slot; return html`${bar(c - bw - 1, m.income, 'b1')}${bar(c + 1, m.expenses, 'b2')}<text x="${c}" y="${H - 6}" text-anchor="middle">${MONTHS[i]}</text>`; })}</g></svg>
  <details><summary>Show as table</summary><table class="plain"><thead><tr><th>Month</th><th class="num">Income</th><th class="num">Expenses</th><th class="num">Net</th></tr></thead><tbody>${months.map((m, i) => html`<tr><td>${MONTHS[i]}</td><td class="num">${$(m.income)}</td><td class="num">${$(m.expenses)}</td><td class="num">${money(m.income - m.expenses)}</td></tr>`)}</tbody></table></details>`;
}
function tip(g, x, y) {
  const el = q('#tip');
  if (!g) { el.hidden = true; return; }
  const [m, a, b] = g.dataset.tip.split('|');
  el.innerHTML = html`<strong>${m}</strong><br><i class="key k1"></i>Income ${a}<br><i class="key k2"></i>Expenses ${b}`;
  el.hidden = false;
  el.style.left = Math.max(8, Math.min(x + 14, innerWidth - el.offsetWidth - 8)) + 'px';
  el.style.top = Math.max(8, y - el.offsetHeight - 10) + 'px';
}
main.addEventListener('mousemove', (e) => tip(e.target.closest('[data-tip]'), e.clientX, e.clientY));
main.addEventListener('mouseleave', () => tip());
main.addEventListener('focusin', (e) => { const g = e.target.closest('[data-tip]'); if (g) { const r = g.getBoundingClientRect(); tip(g, r.left, r.top + 60); } });
main.addEventListener('focusout', () => tip());

// ---- pages: each returns html, or [html, function to run once it is on screen] ----
let acts = {}, dirty = false;
const plural = (n) => `${n} invoice${n === 1 ? '' : 's'}`;

async function dashboard() {
  const r = await api('GET', '/report/' + localDate().slice(0, 4));
  const open = S.invoices.filter((i) => i.balance > 0);
  const late = open.filter((i) => i.state === 'overdue');
  const sum = (a) => a.reduce((n, i) => n + i.balance, 0);
  const ub = unbilled();
  acts.newExpense = () => expenseForm();
  acts.newIncome = () => incomeForm();
  return html`<div class="head"><h1>${S.settings.business_name || 'Dashboard'}</h1><div class="row quickacts"><a class="btn sm-only" href="#/time">Log hours</a><a class="btn sm-only" href="#/mileage">Log trip</a><button data-act="newExpense">Add expense</button><button data-act="newIncome">Record income</button><a class="btn primary" href="#/invoices/new">New invoice</a></div></div>
  ${S.settings.business_name || S.settings.owner ? '' : html`<div class="card"><h2>Start here</h2><p>Add your business name, address and payment details so they appear on your invoices.</p><a class="btn" href="#/settings">Open settings</a></div>`}
  <div class="tiles">
    <div class="tile"><span>Owed to you</span><b>${$(sum(open))}</b><span>${plural(open.length)} unpaid</span></div>
    <div class="tile"><span>Overdue</span><b class="${late.length ? 'neg' : ''}">${$(sum(late))}</b><span>${plural(late.length)}</span></div>
    <div class="tile"><span>Income, ${r.year}</span><b>${$(r.income)}</b><span>received, before sales tax</span></div>
    <div class="tile"><span>Hours not billed yet</span><b>${$(ub.reduce((n, c) => n + c.amount, 0))}</b><span><a href="#/time">${fmtDecimal(ub.reduce((n, c) => n + c.hours, 0), 3)} hr logged</a></span></div>
    <div class="tile"><span>Net profit, ${r.year}</span><b>${money(r.net)}</b></div>
    <div class="tile"><span>Set aside for taxes</span><b>${$(r.reserve)}</b><span>${r.reserve_pct}% of taxable profit</span></div>
  </div>
  <div class="card"><h2>Income and expenses, ${r.year}</h2>${chart(r.months)}</div>
  <div class="card flush"><h2 style="padding:16px 14px 0">Waiting on payment</h2>${invoiceTable(open.sort((a, b) => a.due_date.localeCompare(b.due_date)), 'Nothing outstanding.')}</div>`;
}

const filt = { state: 'all', client: '', year: '', text: '', eyear: '', ecat: '', etext: '' };
const select = (k, label, opts) => html`<select name="${k}" data-input="filter" aria-label="${label}"><option value="">${label}</option>${opts.map(([v, n]) => html`<option value="${v}" ${String(v) === String(filt[k]) ? html`selected` : ''}>${n}</option>`)}</select>`;

function invoicesPage() {
  const rows = () => S.invoices.filter((i) => (filt.state === 'all' || (filt.state === 'open' ? i.balance > 0 : i.state === filt.state))
    && (!filt.client || i.client_id === +filt.client) && (!filt.year || i.issue_date.startsWith(filt.year))
    && (!filt.text || `${i.number} ${i.client} ${i.job ?? ''} ${i.po}`.toLowerCase().includes(filt.text.toLowerCase())));
  const draw = () => {
    const r = rows();
    q('#list').innerHTML = invoiceTable(r, S.invoices.length ? 'No invoices match these filters.' : 'No invoices yet. Create your first one.');
    q('#sum').textContent = `${plural(r.length)}, ${$(r.filter((i) => !['void', 'draft'].includes(i.state)).reduce((n, i) => n + i.total, 0))} billed, ${$(r.reduce((n, i) => n + i.balance, 0))} owed`;
    for (const b of main.querySelectorAll('[data-state]')) b.setAttribute('aria-pressed', b.dataset.state === filt.state);
  };
  acts.state = (el) => { filt.state = el.dataset.state; draw(); };
  acts.filter = (el) => { filt[el.name] = el.value; draw(); };
  return [html`<div class="head"><h1>Invoices</h1><a class="btn primary" href="#/invoices/new">New invoice</a></div>
  <div class="head"><div class="tabs">${[['all', 'All'], ['open', 'Unpaid'], ...['draft', 'overdue', 'partial', 'paid', 'writeoff', 'void'].map((s) => [s, STATES[s]])].map(([k, n]) => html`<button data-act="state" data-state="${k}">${n}</button>`)}</div>
  <div class="row"><input name="text" data-input="filter" type="search" placeholder="Search" aria-label="Search invoices" value="${filt.text}">${select('client', 'All clients', S.clients.map((c) => [c.id, c.name]))}${select('year', 'All years', S.years.map((y) => [y, y]))}</div></div>
  <div class="card flush" id="list"></div><p class="muted small" id="sum"></p>`, draw];
}

function expensesPage() {
  const rows = () => S.expenses.filter((e) => (!filt.eyear || e.date.startsWith(filt.eyear)) && (!filt.ecat || e.category_id === +filt.ecat)
    && (!filt.etext || `${e.vendor} ${e.notes} ${e.job ?? ''}`.toLowerCase().includes(filt.etext.toLowerCase())));
  const draw = () => {
    const r = rows();
    q('#list').innerHTML = r.length ? html`<table><thead><tr><th>Date</th><th>Vendor</th><th class="sm-hide">Category</th><th class="sm-hide">Job</th><th class="sm-hide">Receipt</th><th class="num">Amount</th></tr></thead><tbody>${r.map((e) => html`<tr data-act="edit" data-id="${e.id}"><td class="nowrap">${fmtDate(e.date)}</td><td><button class="link">${e.vendor}</button><div class="small muted sm-only">${e.category}</div></td><td class="sm-hide">${e.category}</td><td class="sm-hide">${e.job}</td><td class="sm-hide">${e.receipt ? html`<a href="/receipts/${e.id}" target="_blank">View</a>` : html`<span class="muted">None</span>`}</td><td class="num">${money(e.amount)}</td></tr>`)}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="sm-hide" colspan="3"></td><td class="num">${$(r.reduce((n, e) => n + e.amount, 0))}</td></tr></tfoot></table>` : html`<div class="empty">${S.expenses.length ? 'No expenses match these filters.' : 'No expenses yet. Add one when you buy something for the business.'}</div>`;
  };
  acts.newExpense = () => expenseForm();
  acts.edit = (el) => expenseForm(S.expenses.find((e) => e.id === +el.dataset.id));
  acts.filter = (el) => { filt[el.name] = el.value; draw(); };
  return [html`<div class="head"><h1>Expenses</h1><button class="primary" data-act="newExpense">Add expense</button></div>
  <div class="head"><div class="row"><input name="etext" data-input="filter" type="search" placeholder="Search" aria-label="Search expenses" value="${filt.etext}">${select('ecat', 'All categories', S.categories.map((c) => [c.id, c.name]))}${select('eyear', 'All years', S.years.map((y) => [y, y]))}</div></div><div class="card flush" id="list"></div>`, draw];
}

function clientsPage() {
  acts.newClient = () => clientForm();
  const total = (c, k) => $(S.invoices.filter((i) => i.client_id === c.id).reduce((n, i) => n + i[k], 0)
    + (k === 'paid' ? S.income.filter((o) => o.client_id === c.id).reduce((n, o) => n + o.amount, 0) : 0));
  return html`<div class="head"><h1>Clients</h1><button class="primary" data-act="newClient">New client</button></div><div class="card flush">${S.clients.length ? html`<table><thead><tr><th>Name</th><th class="sm-hide">Contact</th><th class="num sm-hide">Invoices</th><th class="num">Received</th><th class="num">Owed</th></tr></thead><tbody>
  ${S.clients.map((c) => html`<tr data-href="#/clients/${c.id}"><td><a href="#/clients/${c.id}">${c.name}</a></td><td class="sm-hide">${[c.contact, c.phone, c.email].filter(Boolean).join(', ')}</td><td class="num sm-hide">${S.invoices.filter((i) => i.client_id === c.id).length}</td><td class="num">${total(c, 'paid')}</td><td class="num">${total(c, 'balance')}</td></tr>`)}</tbody></table>` : html`<div class="empty">No clients yet.</div>`}</div>`;
}
const jobTable = (jobs) => html`<table><thead><tr><th>Job</th><th class="sm-hide">Client</th><th>Status</th><th class="num sm-hide">Invoiced</th><th class="num sm-hide">Received</th><th class="num sm-hide">Expenses</th><th class="num">Profit</th></tr></thead><tbody>${jobs.map((j) => html`<tr data-act="job" data-id="${j.id}"><td><button class="link">${j.name}</button></td><td class="sm-hide">${j.client}</td><td>${j.status === 'active' ? 'Active' : 'Done'}</td><td class="num sm-hide">${$(j.invoiced)}</td><td class="num sm-hide">${$(j.collected)}</td><td class="num sm-hide">${$(j.expenses)}</td><td class="num">${money(j.profit)}</td></tr>`)}</tbody></table>`;
const openJob = (el) => jobForm(S.jobs.find((j) => j.id === +el.dataset.id));
function clientPage(id) {
  const c = S.clients.find((x) => x.id === id);
  if (!c) return html`<h1>Client not found</h1>`;
  const jobs = S.jobs.filter((j) => j.client_id === id);
  acts.edit = () => clientForm(c);
  acts.newJob = () => jobForm(null, null, id);
  acts.job = openJob;
  acts.editIncome = editIncome;
  acts.newContract = () => contractForm(null, id);
  acts.editContract = editContract;
  const inc = S.income.filter((o) => o.client_id === id);
  const ks = S.contracts.filter((k) => k.client_id === id);
  return html`<div class="head"><h1>${c.name}</h1><div class="row"><button data-act="edit">Edit client</button><button data-act="newJob">New job</button><a class="btn primary" href="#/invoices/new/${id}">New invoice</a></div></div>
  <div class="card"><div style="white-space:pre-line">${[c.contact, c.phone, c.email, c.address].filter(Boolean).join('\n') || 'No contact details.'}</div>${c.notes ? html`<p class="muted" style="white-space:pre-line;margin-top:10px">${c.notes}</p>` : ''}</div>
  ${jobs.length ? html`<div class="card flush">${jobTable(jobs)}</div>` : ''}<div class="card flush">${invoiceTable(S.invoices.filter((i) => i.client_id === id), 'No invoices for this client yet.')}</div>
  ${inc.length ? html`<div class="card flush"><h2 style="padding:16px 14px 0">Other income</h2>${incomeTable(inc)}</div>` : ''}
  <div class="card flush"><div class="head" style="margin:0;padding:12px 14px 0"><h2>Contracts</h2><button data-act="newContract">Add contract</button></div>${contractTable(ks, 'No contracts stored for this client.', false)}</div>`;
}
function jobsPage() {
  acts.newJob = () => jobForm();
  acts.job = openJob;
  return html`<div class="head"><h1>Jobs</h1><button class="primary" data-act="newJob">New job</button></div><div class="card flush">${S.jobs.length ? jobTable(S.jobs) : html`<div class="empty">No jobs yet. Link invoices and expenses to a job to see its profit.</div>`}</div><p class="muted small">Invoiced and received exclude sales tax. Profit is money received minus expenses.</p>`;
}

async function invoicePage(id) {
  const i = await api('GET', '/invoices/' + id);
  const act = (name) => () => attempt(async () => { await api('POST', `/invoices/${id}/${name}`); await saved(); });
  const ask = (name, title, text, label) => async () => { if (await confirmBox(title, text, label)) await act(name)(); };
  Object.assign(acts, {
    send: act('send'), unsend: act('unsend'),
    reopen: i.status === 'void' ? ask('reopen', 'Reopen this invoice?', 'It will count as owed again. Logged hours that were freed up when it was voided stay unbilled, so make sure they are not billed twice.', 'Reopen') : act('reopen'),
    void: ask('void', 'Void this invoice?', `It stays in your records but no longer counts as owed.${i.hours ? ` Its ${fmtDecimal(i.hours, 3)} logged hours become unbilled again.` : ''}`, 'Void invoice'),
    writeoff: ask('writeoff', 'Write off the balance?', `${$(i.balance)} will no longer count as owed. Payments already received still count as income.`, 'Write off'),
    del: async () => { if (await confirmBox('Delete this draft?', `${i.number} will be permanently deleted.`, 'Delete draft')) attempt(async () => { await api('DELETE', '/invoices/' + id); await load(); go('#/invoices'); }); },
    copy: () => { copyFrom = i; go('#/invoices/new/' + i.client_id); },
    print: () => q('.preview').contentWindow.print(),
    pdf: (el) => attempt(async () => {
      el.disabled = true;
      el.textContent = 'Making PDF…';
      try {
        const res = await fetch(`/invoices/${id}/pdf`);
        if (!res.ok) throw new Error((await res.json()).error);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = `Invoice ${i.number}.pdf`.replace(/[^\w .-]/g, '_');
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      } finally { el.disabled = false; el.textContent = 'Download PDF'; }
    }),
    email: () => {
      const who = i.from.business_name || i.from.owner;
      const body = `Hi ${i.to.contact || i.to.name},\r\n\r\nAttached is invoice ${i.number} for ${$(i.total - i.paid)}, due ${fmtDate(i.due_date)}.\r\n\r\nThank you,\r\n${i.from.owner || who}`;
      location.href = `mailto:${encodeURIComponent(i.to.email).replaceAll('%40', '@')}?subject=${encodeURIComponent(`Invoice ${i.number}${who ? ' from ' + who : ''}`)}&body=${encodeURIComponent(body)}`;
      toast('Attach the downloaded PDF to the email.');
    },
    pay: () => {
      let pid; // if the payment saves but its file is rejected, saving again only retries the file
      openForm({
        title: `Record payment for ${i.number}`,
        fields: [{ k: 'amount', label: 'Amount', type: 'money', required: true, def: i.balance }, { k: 'date', label: 'Date received', type: 'date', required: true, def: localDate() }, { k: 'method', label: 'Method', list: METHODS }, { k: 'reference', label: 'Check or reference number' },
          { k: 'file', label: 'Attachment (optional)', type: 'file', accept: DOC_ACCEPT, wide: true, hint: 'e.g. a photo of the check or the payment confirmation email saved as a PDF' }],
        save: async ({ file, ...v }) => {
          try {
            pid ??= (await api('POST', `/invoices/${id}/payments`, v)).id;
            if (file) await api('PUT', `/payments/${pid}/file`, file, { 'x-file-name': encodeURIComponent(file.name) })
              .catch((x) => { throw new Error(`The payment is saved, but the file was not: ${x.message}`); });
          } finally { await saved(); }
        },
      });
    },
    attachPay: (el) => {
      const p = i.payments.find((x) => x.id === +el.dataset.id);
      openForm({
        title: `Attachment for ${$(p.amount)} on ${fmtDate(p.date)}`, saveLabel: 'Upload',
        fields: [{ k: 'file', label: p.file ? 'Replace file' : 'File (PDF, Word or picture)', type: 'file', accept: DOC_ACCEPT, wide: true, required: true }],
        extra: p.file ? html`<p class="small" style="margin-top:10px">Stored file: ${fileLink(`/documents/payments/${p.id}`, p.file_name)}</p>` : '',
        save: async ({ file }) => { await api('PUT', `/payments/${p.id}/file`, file, { 'x-file-name': encodeURIComponent(file.name) }); await saved(); },
        remove: p.file && (async () => { await api('DELETE', `/payments/${p.id}/file`); await saved(); }),
      });
    },
    unpay: async (el) => { if (await confirmBox('Remove this payment?', 'The amount goes back to being owed.', 'Remove payment')) attempt(async () => { await api('DELETE', '/payments/' + el.dataset.id); await saved(); }); },
  });
  const editable = ['draft', 'sent'].includes(i.status) && !i.payments.length;
  return [html`<div class="head"><div class="row"><h1>${i.number}</h1>${badge(i.state)}</div><div class="row">
    ${editable ? html`<a class="btn" href="#/invoices/${id}/edit">Edit</a>` : ''}<button data-act="print">Print</button><button data-act="email">Email</button><button data-act="pdf">Download PDF</button>
    ${i.status === 'draft' ? html`<button class="primary" data-act="send">Mark as sent</button>` : i.balance > 0 ? html`<button class="primary" data-act="pay">Record payment</button>` : ''}</div></div>
  <div class="invoice-view"><div class="card flush"><iframe class="preview" title="Invoice preview" src="/invoices/${id}/print"></iframe></div>
  <div><div class="card"><h2>${i.client}</h2><table class="plain"><tbody><tr><td>Total</td><td class="num">${$(i.total)}</td></tr>${i.status === 'draft' ? html`<tr><td colspan="2" class="muted small">Not owed until you mark it as sent.</td></tr>` : html`<tr><td>Paid</td><td class="num">${$(i.paid)}</td></tr><tr><td>Balance</td><td class="num"><strong>${$(i.balance)}</strong></td></tr>`}</tbody></table></div>
  <div class="card"><h2>Payments</h2>${i.payments.length ? i.payments.map((p) => html`<p>${$(p.amount)} on ${fmtDate(p.date)}<br>${p.method || p.reference ? html`<span class="small muted">${[p.method, p.reference].filter(Boolean).join(' ')}</span><br>` : ''}<span class="small">${p.file ? html`${fileLink(`/documents/payments/${p.id}`, 'View attachment')} · ` : ''}<button class="link small" data-act="attachPay" data-id="${p.id}">${p.file ? 'Change' : 'Attach file'}</button>${i.status === 'sent' ? html` · <button class="link small" data-act="unpay" data-id="${p.id}">Remove</button>` : ''}</span></p>`) : html`<p class="muted">${i.status === 'draft' ? 'Mark the invoice as sent to record payments.' : 'None yet.'}</p>`}</div>
  ${i.hours ? html`<div class="card"><h2>Hours</h2><p>${fmtDecimal(i.hours, 3)} logged hours are billed on this invoice. <a href="#/time">Time log</a></p></div>` : ''}
  <div class="card"><h2>More</h2><div class="row"><button data-act="copy">Duplicate</button>
  ${i.status === 'draft' ? html`<button class="danger" data-act="del">Delete draft</button>` : ''}
  ${i.status === 'sent' && !i.payments.length ? html`<button data-act="unsend">Back to draft</button><button class="danger" data-act="void">Void</button>` : ''}
  ${i.status === 'sent' && i.balance > 0 ? html`<button class="danger" data-act="writeoff">Write off</button>` : ''}
  ${['void', 'writeoff'].includes(i.status) ? html`<button data-act="reopen">Reopen</button>` : ''}</div></div></div></div>`, fitPreview];
}
// On a phone, shrink the Letter-size invoice preview to fit instead of squeezing its layout.
function fitPreview() {
  const f = q('.preview');
  if (!f) return;
  const box = f.parentElement;
  const k = matchMedia('(max-width: 720px)').matches ? Math.min(1, box.clientWidth / 816) : 1;
  const small = k < 1;
  Object.assign(f.style, { width: small ? '816px' : '', height: small ? '1056px' : '', transform: small ? `scale(${k})` : '' });
  Object.assign(box.style, { height: small ? `${Math.ceil(1056 * k)}px` : '', overflow: small ? 'hidden' : '' });
}
addEventListener('resize', fitPreview);

let copyFrom = null;
async function invoiceEditor(id, clientId) {
  const s = S.settings;
  const src = id ? await api('GET', '/invoices/' + id) : copyFrom;
  copyFrom = null;
  const today = localDate();
  const inv = {
    client_id: src?.client_id ?? clientId ?? '', job_id: src?.job_id ?? '', po: (id && src.po) || '',
    issue_date: id ? src.issue_date : today, due_date: id ? src.due_date : addDays(today, s.terms_days),
    tax_rate: src?.tax_rate ?? s.tax_rate, notes: src?.notes ?? s.invoice_notes,
  };
  const lineRow = (l = { description: '', qty: 1000, unit: '', rate: null, taxable: 0 }) => html`<tr>
    <td><textarea name="description" rows="1" aria-label="Description" placeholder="Labor, materials, …">${l.description}</textarea></td>
    <td class="num"><input name="qty" inputmode="decimal" aria-label="Quantity" value="${fmtDecimal(l.qty, 3)}"></td>
    <td><input name="unit" aria-label="Unit" list="units" maxlength="20" value="${l.unit}"></td>
    <td class="num"><input name="rate" inputmode="decimal" aria-label="Rate" placeholder="0.00" value="${l.rate == null ? '' : centsInput(l.rate)}"></td>
    <td style="text-align:center;padding-top:13px"><input type="checkbox" name="taxable" aria-label="Taxable" ${l.taxable ? html`checked` : ''}></td>
    <td class="num amt"></td><td><button type="button" data-act="rmLine" aria-label="Remove line">✕</button></td></tr>`;
  const clientOpts = (sel) => html`<option value="">Choose…</option>${S.clients.map((c) => html`<option value="${c.id}" ${c.id === +sel ? html`selected` : ''}>${c.name}</option>`)}`;
  const jobOpts = (cid, sel) => html`<option value="">None</option>${S.jobs.filter((j) => j.client_id === +cid && (j.status === 'active' || j.id === +sel)).map((j) => html`<option value="${j.id}" ${j.id === +sel ? html`selected` : ''}>${j.name}</option>`)}`;
  const form = () => q('#inv');
  const readLines = () => [...q('#lines').rows].map((r) => {
    const v = (n) => q(`[name=${n}]`, r);
    return { r, description: v('description').value, qty: parseDecimal(v('qty').value, 3), unit: v('unit').value, rate: parseDecimal(v('rate').value, 2), rateText: v('rate').value, taxable: v('taxable').checked ? 1 : 0 };
  });
  const calc = () => {
    const ls = readLines();
    for (const l of ls) q('.amt', l.r).textContent = l.qty != null && l.rate != null ? $(lineAmount(l.qty, l.rate)) : '';
    const rate = Math.max(parseDecimal(form().elements.tax_rate.value || '0', 3) ?? 0, 0);
    const t = invoiceTotals(ls.filter((l) => l.qty != null && l.rate != null), rate);
    q('#totals').innerHTML = html`<tr><td>Subtotal</td><td class="num">${$(t.subtotal)}</td></tr><tr><td>Sales tax (${fmtDecimal(rate, 3)}%)</td><td class="num">${$(t.tax)}</td></tr><tr><td>Total</td><td class="num">${$(t.total)}</td></tr>`;
  };
  let dueTouched = Boolean(id);
  acts.addLine = () => { q('#lines').insertAdjacentHTML('beforeend', lineRow()); q('#lines tr:last-child textarea').focus(); dirty = true; calc(); };
  acts.rmLine = (el) => { el.closest('tr').remove(); dirty = true; calc(); };
  acts.newClient = () => clientForm(null, (cid) => { form().elements.client_id.innerHTML = clientOpts(cid); form().elements.job_id.innerHTML = jobOpts(cid); dirty = true; });
  acts.newJob = () => {
    const cid = +form().elements.client_id.value;
    if (!cid) return toast('Choose a client first.');
    jobForm(null, (jid) => {
      const job = S.jobs.find((j) => j.id === jid); // its client may have been changed in the dialog
      form().elements.client_id.innerHTML = clientOpts(job.client_id);
      form().elements.job_id.innerHTML = jobOpts(job.client_id, jid);
      dirty = true;
    }, cid);
  };
  acts.save = (el) => attempt(async () => {
    const f = form().elements, body = {};
    body.client_id = Number(f.client_id.value) || null;
    if (!body.client_id) throw new Error('Choose a client.');
    body.job_id = Number(f.job_id.value) || null;
    for (const k of ['issue_date', 'due_date', 'po', 'notes', 'number']) body[k] = f[k].value;
    if (!id) for (const k of ['past', 'paid_date', 'paid_method']) body[k] = f[k].value;
    body.tax_rate = parseDecimal(f.tax_rate.value || '0', 3);
    if (body.tax_rate == null) throw new Error('Sales tax must be a number like 8.25.');
    body.items = readLines().filter((l) => l.description.trim() || l.rateText.trim()).map(({ r, rateText, ...l }, n) => {
      if (l.qty == null) throw new Error(`Line ${n + 1}: quantity must be a number.`);
      if (l.rate == null) throw new Error(`Line ${n + 1}: rate must be a number like 85.00.`);
      return l;
    });
    el.disabled = true;
    try {
      const { id: newId } = await api(id ? 'PUT' : 'POST', '/invoices' + (id ? '/' + id : ''), body);
      dirty = false;
      await load();
      go('#/invoices/' + newId);
    } finally { el.disabled = false; }
  });
  const ready = () => {
    const f = form();
    f.onsubmit = (e) => e.preventDefault();
    f.oninput = (e) => {
      dirty = true;
      if (e.target.name === 'client_id') f.elements.job_id.innerHTML = jobOpts(e.target.value);
      if (e.target.name === 'due_date') dueTouched = true;
      if (e.target.name === 'past') for (const el of f.querySelectorAll('[data-paid]')) el.hidden = e.target.value !== 'paid';
      if (e.target.name === 'issue_date' && !dueTouched && e.target.value) f.elements.due_date.value = addDays(e.target.value, s.terms_days);
      calc();
    };
    calc();
  };
  return [html`<form id="inv"><div class="head"><h1>${id ? 'Edit ' + src.number : 'New invoice'}</h1><div class="row"><a class="btn" href="${id ? '#/invoices/' + id : '#/invoices'}">Cancel</a><button type="button" class="primary" data-act="save">${id ? 'Save changes' : 'Save invoice'}</button></div></div>
  <div class="card"><div class="form">
    <div><label>Client<select name="client_id">${clientOpts(inv.client_id)}</select></label><button type="button" class="link small" data-act="newClient">New client</button></div>
    <div><label>Job (optional)<select name="job_id">${jobOpts(inv.client_id, inv.job_id)}</select></label><button type="button" class="link small" data-act="newJob">New job</button></div>
    <label>Invoice date<input type="date" name="issue_date" value="${inv.issue_date}"></label><label>Due date<input type="date" name="due_date" value="${inv.due_date}"></label>
    <label>PO number (optional)<input name="po" value="${inv.po}" maxlength="60"></label><label>Sales tax %<input name="tax_rate" inputmode="decimal" value="${fmtDecimal(inv.tax_rate, 3)}"></label>
    <label>Invoice number<input name="number" maxlength="40" value="${id ? src.number : ''}" placeholder="Automatic (${s.invoice_prefix}${s.next_number})"></label>
    ${id ? '' : html`<label>Entering an old invoice?<select name="past"><option value="">No, this is a new invoice (saved as a draft)</option><option value="sent">Yes, it was sent but not paid</option><option value="paid">Yes, it was sent and paid in full</option></select></label>
    <label data-paid hidden>Date paid<input type="date" name="paid_date"></label><label data-paid hidden>Paid by<input name="paid_method" list="methods" placeholder="Check, transfer…"></label>
    <datalist id="methods">${METHODS.map((m) => html`<option value="${m}">`)}</datalist>`}
  </div>${id ? '' : html`<p class="hint" style="margin-top:10px">For an old invoice, type its original number and dates. Paid invoices count as income on the date paid.</p>`}</div>
  <div class="card"><div class="scroll"><table class="lines"><thead><tr><th>Description</th><th class="num" style="width:95px">Qty</th><th style="width:85px">Unit</th><th class="num" style="width:125px">Rate</th><th style="width:70px">Taxable</th><th class="num" style="width:120px">Amount</th><th style="width:50px"></th></tr></thead><tbody id="lines">${(src?.items ?? [undefined]).map((l) => lineRow(l))}</tbody></table></div>
  <datalist id="units">${['hr', 'day', 'ea', 'sq ft', 'ft', 'lot'].map((u) => html`<option value="${u}">`)}</datalist>
  ${id && src.hours ? html`<p class="hint">This invoice was made from logged hours. Editing these lines does not change the time log.</p>` : ''}
  <button type="button" data-act="addLine" style="margin-top:8px">Add line</button><table class="totals"><tbody id="totals"></tbody></table></div>
  <div class="card"><label>Notes on the invoice<textarea name="notes">${inv.notes}</textarea></label></div></form>`, ready];
}

// ---- time log ----
const tfilt = { month: localDate().slice(0, 7), client: '', status: 'all' };
let lastTime = {}; // date, client, job, bucket and rate carry over to the next entry
const groupKey = (t) => t.bucket.toLowerCase() + '\n' + t.rate;
function groupHours(rows) {
  const g = new Map();
  for (const t of rows) {
    const x = g.get(groupKey(t)) ?? { bucket: t.bucket, rate: t.rate, hours: 0 };
    x.hours += t.hours;
    g.set(groupKey(t), x);
  }
  return [...g.values()].sort((a, b) => a.bucket.localeCompare(b.bucket, 'en', { sensitivity: 'base' }) || b.rate - a.rate);
}
const groupAmount = (groups) => groups.reduce((n, x) => n + lineAmount(x.hours, x.rate), 0);
// Unbilled hours per client, priced the way they will be on the invoice (one line per bucket and rate).
function unbilled() {
  const by = new Map();
  for (const t of S.time) {
    if (t.invoice_id) continue;
    const c = by.get(t.client_id) ?? { client_id: t.client_id, client: t.client, hours: 0, from: t.date, rows: [] };
    c.hours += t.hours;
    if (t.date < c.from) c.from = t.date;
    c.rows.push(t);
    by.set(t.client_id, c);
  }
  for (const c of by.values()) c.amount = groupAmount(groupHours(c.rows));
  return [...by.values()].sort((a, b) => a.client.localeCompare(b.client));
}
function rateFor(clientId, bucket) {
  const mine = S.time.filter((t) => t.client_id === clientId); // newest first
  const b = String(bucket ?? '').trim().toLowerCase();
  return (mine.find((t) => t.bucket.toLowerCase() === b) ?? mine[0])?.rate ?? S.clients.find((c) => c.id === clientId)?.rate ?? 0;
}
const jobChoices = (cid, sel) => [['', 'None'], ...S.jobs.filter((j) => j.client_id === +cid && (j.status === 'active' || j.id === +sel)).map((j) => [j.id, j.name])];
const NEW_BUCKET = '__new_bucket__';
// The saved bucket list, plus the entry's own bucket if it was since removed from the list.
function bucketChoices(current, offerNew) {
  const names = S.buckets.map((b) => b.name);
  if (current && !names.some((n) => n.toLowerCase() === current.toLowerCase())) names.push(current);
  return [...(names.length ? [] : [['', 'Choose…']]), ...names.map((n) => [n, n]), ...(offerNew ? [[NEW_BUCKET, 'New bucket…']] : [])];
}
const timeFields = (cid, jid, bucket, offerNew) => [
  { k: 'date', label: 'Date', type: 'date', required: true },
  { k: 'client_id', label: 'Client', type: 'select', id: true, required: true, options: [['', 'Choose…'], ...S.clients.map((c) => [c.id, c.name])] },
  { k: 'job_id', label: 'Job', type: 'select', id: true, options: jobChoices(cid, jid) },
  { k: 'bucket', label: 'Bucket', type: 'select', required: true, options: bucketChoices(bucket, offerNew) },
  { k: 'hours', label: 'Hours', type: 'hours', required: true, hint: '1.5 or 1:30' },
  { k: 'rate', label: 'Rate per hour', type: 'money', required: true },
  { k: 'notes', label: 'Notes (not printed on the invoice)' },
];
function wireTime(form) {
  let lastBucket = form.elements.bucket.value;
  form.addEventListener('input', (e) => {
    const f = form.elements, cid = +f.client_id.value;
    if (e.target.name === 'bucket' && f.bucket.value === NEW_BUCKET) {
      f.bucket.value = lastBucket;
      // Add it without redrawing the page, so hours already typed stay put.
      bucketForm(null, (id) => {
        const name = S.buckets.find((b) => b.id === id)?.name ?? lastBucket;
        f.bucket.innerHTML = html`${bucketChoices(name, true).map(([v, n]) => html`<option value="${v}">${n}</option>`)}`;
        f.bucket.value = lastBucket = name;
        if (cid) f.rate.value = centsInput(rateFor(cid, name));
      });
      return;
    }
    if (e.target.name === 'bucket') lastBucket = f.bucket.value;
    if (e.target.name === 'client_id') f.job_id.innerHTML = html`${jobChoices(cid).map(([v, n]) => html`<option value="${v}">${n}</option>`)}`;
    if ((e.target.name === 'client_id' || e.target.name === 'bucket') && cid) f.rate.value = centsInput(rateFor(cid, f.bucket.value));
  });
}
function timeForm(t) {
  openForm({
    title: 'Edit hours', values: t, fields: timeFields(t.client_id, t.job_id, t.bucket),
    save: (v) => upsert('/time', t, v),
    remove: async () => { await api('DELETE', '/time/' + t.id); await saved(); },
  });
  wireTime(q('form', dialog));
}
function billForm(clientId) {
  const open = unbilled();
  if (!open.length) return toast('All logged hours are already billed.');
  const first = open.find((c) => c.client_id === clientId) ?? open[0];
  // Billing on the 1st for last month is the usual case, so default to the end of last month when there is work in it.
  const endOfLastMonth = addDays(localDate().slice(0, 8) + '01', -1);
  const defTo = (c) => (c.from <= endOfLastMonth ? endOfLastMonth : localDate());
  openForm({
    title: 'Bill hours', saveLabel: 'Create draft invoice', values: { client_id: first.client_id, from: first.from, to: defTo(first) },
    fields: [
      { k: 'client_id', label: 'Client', type: 'select', id: true, wide: true, options: open.map((c) => [c.client_id, `${c.client} (${fmtDecimal(c.hours, 3)} hr unbilled)`]) },
      { k: 'from', label: 'From', type: 'date' }, { k: 'to', label: 'Through', type: 'date', required: true },
    ],
    extra: html`<div id="billPreview" style="margin-top:16px"></div>`,
    save: async (v) => { const { id } = await api('POST', '/time/bill', v); await load(); go('#/invoices/' + id); },
  });
  const form = q('form', dialog);
  const preview = () => {
    const f = form.elements, cid = +f.client_id.value;
    const rows = S.time.filter((t) => !t.invoice_id && t.client_id === cid && (!f.from.value || t.date >= f.from.value) && t.date <= f.to.value);
    const groups = groupHours(rows);
    q('#billPreview').innerHTML = rows.length ? html`<table class="plain"><thead><tr><th>Invoice line</th><th class="num">Hours</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>
      <tbody>${groups.map((x) => html`<tr><td>${x.bucket}</td><td class="num">${fmtDecimal(x.hours, 3)}</td><td class="num">${$(x.rate)}</td><td class="num">${$(lineAmount(x.hours, x.rate))}</td></tr>`)}</tbody>
      <tfoot><tr><td>Total</td><td class="num">${fmtDecimal(rows.reduce((n, t) => n + t.hours, 0), 3)}</td><td></td><td class="num">${$(groupAmount(groups))}</td></tr></tfoot></table>
      <p class="hint">${rows.length} entries. You can review and edit the draft before sending it.</p>` : html`<p class="muted">No unbilled hours for this client in these dates.</p>`;
  };
  form.addEventListener('input', (e) => {
    if (e.target.name === 'client_id') {
      const c = open.find((x) => x.client_id === +e.target.value);
      form.elements.from.value = c.from;
      form.elements.to.value = defTo(c);
    }
    preview();
  });
  preview();
}
function timePage() {
  acts.newClient = () => clientForm();
  if (!S.clients.length) return html`<div class="head"><h1>Time</h1></div><div class="card"><p>Add a client before logging hours.</p><button class="primary" data-act="newClient">New client</button></div>`;
  const months = [...new Set([localDate().slice(0, 7), ...S.time.map((t) => t.date.slice(0, 7))])].sort().reverse();
  const rows = () => S.time.filter((t) => (!tfilt.month || t.date.startsWith(tfilt.month)) && (!tfilt.client || t.client_id === +tfilt.client)
    && (tfilt.status === 'all' || (tfilt.status === 'unbilled') === !t.invoice_id));
  const drawOpen = () => {
    const open = unbilled();
    q('#unbilled').innerHTML = open.length ? html`<table><thead><tr><th>Client</th><th class="sm-hide">Oldest entry</th><th class="num">Hours</th><th class="num">Amount</th><th></th></tr></thead><tbody>${open.map((c) => html`<tr><td>${c.client}</td><td class="nowrap sm-hide">${fmtDate(c.from)}</td><td class="num">${fmtDecimal(c.hours, 3)}</td><td class="num">${$(c.amount)}</td><td class="num"><button data-act="bill" data-id="${c.client_id}"><span class="sm-hide">Create invoice</span><span class="sm-only">Bill</span></button></td></tr>`)}</tbody></table>`
      : html`<div class="empty">${S.time.length ? 'All logged hours are billed.' : 'Hours you log show up here until you bill them.'}</div>`;
  };
  const draw = () => {
    const r = rows();
    q('#list').innerHTML = r.length ? html`<table><thead><tr><th>Date</th><th class="sm-hide">Client</th><th>Bucket</th><th class="sm-hide">Notes</th><th class="num">Hours</th><th class="num sm-hide">Amount</th><th>Invoice</th></tr></thead><tbody>${r.map((t) => html`<tr data-act="editTime" data-id="${t.id}"><td class="nowrap">${fmtDate(t.date)}</td><td class="sm-hide">${t.client}${t.job ? html`<div class="small muted">${t.job}</div>` : ''}</td><td>${t.bucket}<div class="small muted sm-only">${t.client}</div></td><td class="sm-hide">${t.notes}</td><td class="num">${fmtDecimal(t.hours, 3)}</td><td class="num sm-hide">${$(lineAmount(t.hours, t.rate))}</td><td>${t.invoice ? html`<a href="#/invoices/${t.invoice_id}">${t.invoice}</a>` : html`<span class="badge">Unbilled</span>`}</td></tr>`)}</tbody>
      <tfoot><tr><td>Total</td><td class="sm-hide"></td><td></td><td class="sm-hide"></td><td class="num">${fmtDecimal(r.reduce((n, t) => n + t.hours, 0), 3)}</td><td class="num sm-hide">${$(r.reduce((n, t) => n + lineAmount(t.hours, t.rate), 0))}</td><td></td></tr></tfoot></table>`
      : html`<div class="empty">${S.time.length ? 'No hours match these filters.' : 'No hours logged yet. Add your first entry above.'}</div>`;
    q('#buckets').textContent = groupHours(r.map((t) => ({ ...t, rate: 0 }))).sort((a, b) => b.hours - a.hours).map((x) => `${x.bucket}: ${fmtDecimal(x.hours, 3)} hr`).join('  ·  ');
    for (const b of main.querySelectorAll('[data-tstatus]')) b.setAttribute('aria-pressed', b.dataset.tstatus === tfilt.status);
  };
  acts.tstatus = (el) => { tfilt.status = el.dataset.tstatus; draw(); };
  acts.tfilter = (el) => { tfilt[el.name] = el.value; draw(); };
  acts.bill = (el) => billForm(Number(el.dataset.id) || null);
  acts.editTime = (el) => {
    const t = S.time.find((x) => x.id === +el.dataset.id);
    if (!t.invoice_id) return timeForm(t);
    toast(`These hours are billed on ${t.invoice}. ${t.invoice_status === 'draft' ? 'Delete that draft' : 'Void that invoice'} to change them.`);
  };
  const cid = lastTime.client_id ?? (S.clients.length === 1 ? S.clients[0].id : '');
  const start = { date: localDate(), bucket: S.buckets[0]?.name, ...lastTime, client_id: cid };
  if (cid && start.rate == null) start.rate = rateFor(cid, start.bucket);
  const ready = () => {
    drawOpen();
    draw();
    const f = q('#addtime');
    wireTime(f);
    f.onsubmit = (e) => {
      e.preventDefault();
      attempt(async () => {
        const fields = timeFields();
        for (const x of fields) if (x.required && !f.elements[x.k].value.trim()) { f.elements[x.k].focus(); throw new Error(`${x.label} is required.`); }
        const v = readForm(f, fields);
        await api('POST', '/time', v);
        lastTime = { date: v.date, client_id: v.client_id, job_id: v.job_id, bucket: v.bucket, rate: v.rate };
        await load();
        f.elements.hours.value = '';
        f.elements.notes.value = '';
        f.elements.hours.focus();
        drawOpen();
        draw();
        toast(`Added ${fmtDecimal(v.hours, 3)} hr`);
      });
    };
  };
  return [html`<div class="head"><h1>Time</h1><button class="primary" data-act="bill">Bill hours</button></div>
  <form id="addtime" class="card" novalidate><h2>Log hours</h2><div class="form quick">${timeFields(cid, start.job_id, start.bucket, true).map((x) => fieldHtml(x, start[x.k]))}<div class="add"><button class="primary">Add</button></div></div></form>
  <div class="card flush"><h2 style="padding:16px 14px 0">Not billed yet</h2><div id="unbilled"></div></div>
  <div class="head"><div class="tabs">${[['all', 'All'], ['unbilled', 'Unbilled'], ['billed', 'Billed']].map(([k, n]) => html`<button data-act="tstatus" data-tstatus="${k}">${n}</button>`)}</div>
  <div class="row"><select name="month" data-input="tfilter" aria-label="Month"><option value="">All months</option>${months.map((m) => html`<option value="${m}" ${m === tfilt.month ? html`selected` : ''}>${monthName(m)}</option>`)}</select>
  <select name="client" data-input="tfilter" aria-label="Client"><option value="">All clients</option>${S.clients.map((c) => html`<option value="${c.id}" ${String(c.id) === tfilt.client ? html`selected` : ''}>${c.name}</option>`)}</select></div></div>
  <div class="card flush" id="list"></div><p class="muted small" id="buckets"></p>`, ready];
}

// ---- mileage ----
const mfilt = { year: localDate().slice(0, 4) };
let lastTrip = {}; // client, job, starting point and round trip carry over to the next trip
const cents1 = (r) => `${fmtDecimal(r, 1)}¢`;
// Rates in effect during a year: the one carried in on Jan 1, then any that start during the year. S.mileage_rates is newest first.
function yearRates(y) {
  const carried = S.mileage_rates.find((r) => r.start <= `${y}-01-01`);
  const during = S.mileage_rates.filter((r) => r.start > `${y}-01-01` && r.start.startsWith(y)).reverse();
  return [...(carried ? [{ ...carried, start: `${y}-01-01` }] : []), ...during];
}
const tripFields = (cid, jid) => {
  const places = [...new Set(S.trips.flatMap((t) => [t.start, t.dest]).filter(Boolean))];
  return [
    { k: 'date', label: 'Date', type: 'date', required: true },
    { k: 'client_id', label: 'Client', type: 'select', id: true, options: [['', 'None'], ...S.clients.map((c) => [c.id, c.name])] },
    { k: 'job_id', label: 'Job', type: 'select', id: true, options: jobChoices(cid, jid) },
    { k: 'purpose', label: 'Business purpose', required: true, cls: 'span2', list: [...new Set(S.trips.map((t) => t.purpose))] },
    { k: 'start', label: 'From', list: places, cls: 'span2' }, { k: 'dest', label: 'To', list: places },
    { k: 'miles', label: 'Miles (one way)', type: 'decimal', places: 1, required: true, example: '23.4' },
    { k: 'round_trip', label: 'Round trip', type: 'check' },
    { k: 'notes', label: 'Notes', cls: 'span4' },
  ];
};
const wireJobs = (form) => form.elements.client_id.addEventListener('input', () => {
  form.elements.job_id.innerHTML = html`${jobChoices(form.elements.client_id.value).map(([v, n]) => html`<option value="${v}">${n}</option>`)}`;
});
function tripForm(t) {
  openForm({
    title: 'Edit trip', values: t, fields: tripFields(t.client_id, t.job_id),
    save: (v) => upsert('/trips', t, v),
    remove: async () => { await api('DELETE', '/trips/' + t.id); await saved(); },
  });
  wireJobs(q('form', dialog));
}
function rateForm(r) {
  openForm({
    title: r ? 'Edit mileage rate' : 'New mileage rate', values: r ?? { start: `${+localDate().slice(0, 4) + 1}-01-01` },
    fields: [
      { k: 'start', label: 'Starts on', type: 'date', required: true, hint: 'Usually January 1. Use the IRS start date for a mid-year change.' },
      { k: 'rate', label: 'Cents per mile', type: 'decimal', places: 1, required: true, example: '72.5', hint: 'The IRS business standard mileage rate' },
    ],
    save: async (v) => { await api('PUT', '/mileage-rates', { ...v, old: r?.start }); await saved(); },
    remove: r && (async () => { await api('DELETE', '/mileage-rates/' + r.start); await saved(); }),
  });
}
function mileagePage() {
  const years = [...new Set([+localDate().slice(0, 4), ...S.trips.map((t) => +t.date.slice(0, 4))])].sort((a, b) => b - a);
  if (!years.includes(+mfilt.year)) mfilt.year = String(years[0]);
  const draw = () => {
    const y = mfilt.year, r = S.trips.filter((t) => t.date.startsWith(y));
    const miles = r.reduce((n, t) => n + t.total_miles, 0), ded = r.reduce((n, t) => n + t.deduction, 0);
    // Car costs already entered as expenses would double up with the standard rate.
    const line9 = new Set(S.categories.filter((c) => c.line === '9').map((c) => c.id));
    const car = S.expenses.filter((e) => e.date.startsWith(y) && line9.has(e.category_id)).reduce((n, e) => n + e.amount, 0);
    q('#msum').innerHTML = html`<div class="tile"><span>Business miles, ${y}</span><b>${fmtDecimal(miles, 1)}</b><span>${r.length} trip${r.length === 1 ? '' : 's'}</span></div>
      <div class="tile"><span>IRS rate, ${y}</span><b>${yearRates(y).map((x) => cents1(x.rate)).join(' → ') || '–'}</b><span>${yearRates(y).length > 1 ? yearRates(y).slice(1).map((x) => `${cents1(x.rate)} from ${fmtDate(x.start)}`).join(', ') : 'per mile'}</span></div>
      <div class="tile"><span>Deduction, ${y}</span><b>${$(ded)}</b><span>lowers your taxable profit</span></div>`;
    q('#mwarn').innerHTML = car ? html`<p class="hint">You also have ${$(car)} of car expenses in ${y}. With the standard mileage rate, don't also deduct gas, repairs, insurance or depreciation for the same car. Parking and tolls for business trips are still deductible.</p>` : '';
    q('#list').innerHTML = r.length ? html`<table><thead><tr><th>Date</th><th>Business purpose</th><th class="sm-hide">Route</th><th class="num">Miles</th><th class="num">Deduction</th></tr></thead><tbody>${r.map((t) => html`<tr data-act="editTrip" data-id="${t.id}"><td class="nowrap">${fmtDate(t.date)}</td><td><button class="link">${t.purpose}</button>${t.client ? html`<div class="small muted">${[t.client, t.job].filter(Boolean).join(' · ')}</div>` : ''}</td><td class="sm-hide">${[t.start, t.dest].filter(Boolean).join(' → ')}${t.round_trip ? html` <span class="badge">Round trip</span>` : ''}</td><td class="num">${fmtDecimal(t.total_miles, 1)}</td><td class="num">${$(t.deduction)}</td></tr>`)}</tbody>
      <tfoot><tr><td colspan="2">Total</td><td class="sm-hide"></td><td class="num">${fmtDecimal(miles, 1)}</td><td class="num">${$(ded)}</td></tr></tfoot></table>`
      : html`<div class="empty">No trips logged in ${y}.</div>`;
  };
  acts.mfilter = (el) => { mfilt.year = el.value; draw(); };
  acts.newRate = () => rateForm();
  acts.editRate = (el) => rateForm(S.mileage_rates.find((r) => r.start === el.dataset.id));
  acts.editTrip = (el) => tripForm(S.trips.find((t) => t.id === +el.dataset.id));
  const cid = lastTrip.client_id ?? (S.clients.length === 1 ? S.clients[0].id : '');
  const start = { date: localDate(), ...lastTrip, client_id: cid };
  const ready = () => {
    draw();
    const f = q('#addtrip');
    wireJobs(f);
    f.onsubmit = (e) => {
      e.preventDefault();
      attempt(async () => {
        const fields = tripFields();
        for (const x of fields) if (x.required && !f.elements[x.k].value.trim()) { f.elements[x.k].focus(); throw new Error(`${x.label} is required.`); }
        const v = readForm(f, fields);
        if (!v.miles) throw new Error('Miles must be more than zero.');
        await api('POST', '/trips', v);
        lastTrip = { client_id: v.client_id, job_id: v.job_id, start: v.start, round_trip: v.round_trip };
        await load();
        for (const k of ['purpose', 'dest', 'miles', 'notes']) f.elements[k].value = '';
        mfilt.year = v.date.slice(0, 4);
        q('[data-input=mfilter]').innerHTML = html`${[...new Set([...years, +mfilt.year])].sort((a, b) => b - a).map((n) => html`<option ${String(n) === mfilt.year ? html`selected` : ''}>${n}</option>`)}`;
        draw();
        toast(`Logged ${fmtDecimal(v.miles * (v.round_trip ? 2 : 1), 1)} miles`);
      });
    };
  };
  return [html`<div class="head"><h1>Mileage</h1><select data-input="mfilter" aria-label="Year" style="width:auto">${years.map((n) => html`<option ${String(n) === mfilt.year ? html`selected` : ''}>${n}</option>`)}</select></div>
  <div class="tiles" id="msum"></div><div id="mwarn"></div>
  <form id="addtrip" class="card" novalidate><h2>Log a trip</h2><div class="form tripq">${tripFields(cid, start.job_id).map((x) => fieldHtml(x, start[x.k]))}<div class="add"><button class="primary">Add</button></div></div></form>
  <div class="card flush" id="list"></div>
  <div class="card"><div class="head" style="margin:0"><h2>IRS mileage rates</h2><button data-act="newRate">Add rate</button></div><table class="plain"><thead><tr><th>Starts on</th><th class="num">Per mile</th></tr></thead><tbody>${S.mileage_rates.map((r) => html`<tr data-act="editRate" data-id="${r.start}"><td><button class="link">${fmtDate(r.start)}</button></td><td class="num">${cents1(r.rate)}</td></tr>`)}</tbody></table>
  <p class="hint">Each trip uses the rate in effect on its date. The IRS announces each year's rate in late December, and occasionally changes it mid-year.</p></div>
  <p class="muted small">Log driving between work locations, such as to a client's office. Driving from home to a regular workplace is commuting and does not count, unless your home office is your main place of business. Keep this log; the IRS asks for date, miles and purpose for each trip.</p>`, ready];
}

const ifilt = { year: '' };
function incomePage() {
  acts.newIncome = () => incomeForm();
  acts.editIncome = editIncome;
  acts.ifilter = (el) => { ifilt.year = el.value; render(); };
  const rows = S.income.filter((o) => !ifilt.year || o.date.startsWith(ifilt.year));
  return html`<div class="head"><h1>Other income</h1><button class="primary" data-act="newIncome">Record income</button></div>
  <div class="head"><p class="muted" style="margin:0">Money received without an invoice, such as milestone bonuses. Invoice payments are recorded on each invoice.</p>
  <select data-input="ifilter" aria-label="Year" style="width:auto"><option value="">All years</option>${S.years.map((y) => html`<option ${String(y) === ifilt.year ? html`selected` : ''}>${y}</option>`)}</select></div>
  <div class="card flush">${incomeTable(rows, S.income.length ? 'No income recorded in this year.' : 'Nothing recorded yet. Use Record income when you are paid without an invoice.')}</div>`;
}

let repYear = null;
async function reportsPage() {
  const y = repYear ?? +localDate().slice(0, 4);
  const r = await api('GET', '/report/' + y);
  acts.year = (el) => { repYear = +el.value; render(); };
  const ag = r.aging.reduce((a, x) => x.buckets.map((b, i) => b + a[i]), [0, 0, 0, 0, 0]);
  return html`<div class="head"><h1>Reports</h1><div class="row"><select data-input="year" aria-label="Year">${S.years.map((n) => html`<option ${n === y ? html`selected` : ''}>${n}</option>`)}</select>${[['invoices', 'invoices'], ['payments', 'money received'], ['expenses', 'expenses'], ['mileage', 'mileage'], ['time', 'time']].map(([k, n]) => html`<a class="btn" href="/export/${k}-${y}.csv" download>Export ${n}</a>`)}</div></div>
  <div class="card"><h2>Income and expenses, ${y}</h2>${chart(r.months)}</div>
  <div class="grid2"><div class="card"><h2>Profit and loss, ${y}</h2><div class="scroll"><table class="plain"><thead><tr><th>Category</th><th>Sched. C</th><th class="num">Cash</th><th class="num">For taxes</th></tr></thead><tbody>
    <tr><td>Income received</td><td></td><td class="num">${$(r.income)}</td><td class="num">${$(r.income)}</td></tr>
    ${r.categories.map((c) => html`<tr><td>${c.name}</td><td>${c.line}</td><td class="num">${$(-c.spent)}</td><td class="num">${$(-c.deductible)}</td></tr>`)}</tbody>
    <tfoot><tr><td colspan="2">Profit</td><td class="num">${money(r.net)}</td><td class="num">${money(r.taxable)}</td></tr></tfoot></table></div>
    <p class="hint">Cash basis: income counts when you are paid, including other income such as bonuses. Sales tax is left out of income; you collected ${$(r.salesTax)} of it in ${y}.</p></div>
  <div class="card"><h2>Tax set-aside, ${y}</h2><div class="scroll"><table class="plain"><thead><tr><th>Earned in</th><th>Usually due</th><th class="num">Profit</th><th class="num">Set aside</th></tr></thead><tbody>${r.periods.map((p) => html`<tr><td>${p.label}</td><td>${p.due}</td><td class="num">${money(p.profit)}</td><td class="num">${money(p.reserve)}</td></tr>`)}</tbody><tfoot><tr><td colspan="2">Total</td><td class="num">${money(r.taxable)}</td><td class="num">${$(r.reserve)}</td></tr></tfoot></table></div>
    <p class="hint">A flat ${r.reserve_pct}% planning figure you can change in Settings, not a tax calculation. A negative amount means an earlier period set aside too much. Due dates move when they land on a weekend or holiday.</p></div>
  <div class="card"><h2>Income by client, ${y}</h2>${r.clients.length ? html`<table class="plain"><tbody>${r.clients.map((c) => html`<tr><td>${c.client}</td><td class="num">${$(c.income)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No payments this year.</p>`}</div></div>
  <div class="card"><h2>Who owes you today</h2>${r.aging.length ? html`<div class="scroll"><table class="plain"><thead><tr><th>Client</th><th class="num">Not due</th><th class="num">1–30 days late</th><th class="num">31–60</th><th class="num">61–90</th><th class="num">Over 90</th><th class="num">Total</th></tr></thead><tbody>${r.aging.map((a) => html`<tr><td>${a.client}</td>${a.buckets.map((b) => html`<td class="num">${b ? $(b) : '–'}</td>`)}<td class="num">${$(a.total)}</td></tr>`)}</tbody><tfoot><tr><td>Total</td>${ag.map((b) => html`<td class="num">${$(b)}</td>`)}<td class="num">${$(ag.reduce((a, b) => a + b))}</td></tr></tfoot></table></div>` : html`<p class="muted">Nothing outstanding.</p>`}</div>`;
}

function settingsPage() {
  const s = S.settings;
  let logo = s.logo;
  const biz = [{ k: 'business_name', label: 'Business name' }, { k: 'owner', label: 'Your name' }, { k: 'phone', label: 'Phone' }, { k: 'email', label: 'Email', type: 'email' }, { k: 'address', label: 'Address', type: 'textarea', wide: true }, { k: 'license', label: 'Contractor license number' }];
  const inv = [{ k: 'invoice_prefix', label: 'Invoice number prefix' }, { k: 'next_number', label: 'Next invoice number', type: 'int' }, { k: 'terms_days', label: 'Payment due after (days)', type: 'int' }, { k: 'tax_rate', label: 'Default sales tax %', type: 'pct' }, { k: 'payment_info', label: 'How to pay (printed on invoices)', type: 'textarea', wide: true }, { k: 'invoice_notes', label: 'Default invoice notes', type: 'textarea', wide: true }, { k: 'reserve_pct', label: 'Set aside for taxes (% of profit)', type: 'int' }];
  const drawLogo = () => { q('#logo').innerHTML = logo ? html`<img src="${logo}" alt="Your logo" style="max-height:70px;max-width:220px;background:#fff;padding:4px"> <button type="button" class="link" data-act="rmLogo">Remove</button>` : ''; };
  // Saving a category redraws this page, which would discard unsaved settings.
  const cat = (c) => (dirty ? toast('Save your settings first.') : categoryForm(c));
  acts.rmLogo = () => { logo = ''; dirty = true; drawLogo(); };
  acts.cat = (el) => cat(S.categories.find((c) => c.id === +el.dataset.id));
  acts.newCat = () => cat();
  acts.bucket = (el) => (dirty ? toast('Save your settings first.') : bucketForm(S.buckets.find((b) => b.id === +el.dataset.id)));
  acts.newBucket = () => (dirty ? toast('Save your settings first.') : bucketForm());
  const ready = () => {
    drawLogo();
    const f = q('#set');
    f.oninput = () => (dirty = true);
    f.elements.logo.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const r = new FileReader();
      r.onload = () => { logo = r.result; drawLogo(); };
      r.readAsDataURL(file);
    };
    f.onsubmit = (e) => {
      e.preventDefault();
      attempt(async () => { await api('PUT', '/settings', { ...readForm(f, [...biz, ...inv]), logo }); dirty = false; await load(); toast('Saved'); });
    };
  };
  return [html`<form id="set" novalidate><div class="head"><h1>Settings</h1><button class="primary">Save settings</button></div>
  <div class="card"><h2>Your business</h2><div class="form">${biz.map((f) => fieldHtml(f, s[f.k]))}<label>Logo (PNG or JPEG)<input type="file" name="logo" accept=".png,.jpg,.jpeg"></label><div class="wide" id="logo"></div></div></div>
  <div class="card"><h2>Invoices and taxes</h2><div class="form">${inv.map((f) => fieldHtml(f, s[f.k]))}</div></div></form>
  <div class="card"><div class="head" style="margin:0"><h2>Time buckets</h2><button data-act="newBucket">New bucket</button></div>${S.buckets.length ? html`<table class="plain"><thead><tr><th>Name</th><th class="num">Hours logged</th></tr></thead><tbody>${S.buckets.map((b) => html`<tr data-act="bucket" data-id="${b.id}"><td><button class="link">${b.name}</button></td><td class="num">${fmtDecimal(S.time.filter((t) => t.bucket.toLowerCase() === b.name.toLowerCase()).reduce((n, t) => n + t.hours, 0), 3)}</td></tr>`)}</tbody></table>` : html`<p class="muted">No buckets yet.</p>`}<p class="hint">Each bucket becomes its own line on the invoice when you bill hours. Removing a bucket only takes it off the list; hours already logged keep it.</p></div>
  <div class="card"><div class="head" style="margin:0"><h2>Expense categories</h2><button data-act="newCat">New category</button></div><table class="plain"><thead><tr><th>Name</th><th>Schedule C line</th><th class="num">Deductible</th></tr></thead><tbody>${S.categories.map((c) => html`<tr data-act="cat" data-id="${c.id}"><td><button class="link">${c.name}</button></td><td>${c.line}</td><td class="num">${c.deductible_pct}%</td></tr>`)}</tbody></table><p class="hint">Line numbers and percentages are starting points. Check them against the current form or with your tax preparer.</p></div>`, ready];
}

// ---- phone menu: More opens the full menu over the page ----
const more = q('#more');
const setMenu = (open) => { document.body.classList.toggle('menu-open', open); more.setAttribute('aria-expanded', open); };
more.onclick = (e) => { e.stopPropagation(); setMenu(!document.body.classList.contains('menu-open')); };
q('#menu').addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });
document.addEventListener('click', (e) => { if (document.body.classList.contains('menu-open') && !e.target.closest('#menu')) setMenu(false); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });

// ---- routing ----
const PAGES = { time: timePage, invoices: invoicesPage, income: incomePage, expenses: expensesPage, clients: clientsPage, jobs: jobsPage, contracts: contractsPage, mileage: mileagePage, reports: reportsPage, settings: settingsPage };
let current = location.hash, seq = 0;
function route(a, b, c) {
  if (a === 'invoices' && b === 'new') return () => invoiceEditor(null, Number(c) || null);
  if (a === 'invoices' && b) return c === 'edit' ? () => invoiceEditor(+b) : () => invoicePage(+b);
  if (a === 'clients' && b) return () => clientPage(+b);
  return PAGES[a] ?? dashboard;
}
async function render() {
  const mine = ++seq;
  tip();
  dirty = false;
  acts = {};
  const [a, b, c] = location.hash.replace(/^#\/?/, '').split('/');
  for (const n of document.querySelectorAll('[data-nav]')) {
    if (n.dataset.nav === a) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  }
  // On phones, light up More when the page lives in the menu rather than the tab bar.
  more.classList.toggle('here', ![...document.querySelectorAll('.tabbar [data-nav]')].some((n) => n.dataset.nav === a));
  try {
    if (!S) await load();
    const out = await route(a, b, c)();
    if (mine !== seq) return;
    const [body, ready] = Array.isArray(out) ? out : [out];
    main.innerHTML = body;
    ready?.();
  } catch (e) {
    if (mine === seq) main.innerHTML = html`<h1>Something went wrong</h1><p>${e.message}</p>`;
  }
}
addEventListener('hashchange', () => {
  if (location.hash === current) return;
  if (dirty && !confirm('Leave without saving your changes?')) { history.replaceState(null, '', current || '#/'); return; }
  current = location.hash;
  scrollTo(0, 0);
  render();
});
addEventListener('beforeunload', (e) => { if (dirty) e.preventDefault(); });
main.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act], [data-href], a');
  if (!el || el.matches('a')) return;
  if (el.dataset.act) acts[el.dataset.act]?.(el);
  else location.hash = el.dataset.href;
});
main.addEventListener('input', (e) => { const k = e.target.dataset?.input; if (k) acts[k]?.(e.target); });
render();
