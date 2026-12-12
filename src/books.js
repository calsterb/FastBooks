// Accounting rules. Everything that changes data goes through here.
import { tx, DEFAULT_SETTINGS } from './db.js';
import { lineAmount, invoiceTotals, divRound, localDate, addDays, fmtDate, monthName, MAX_QTY, MAX_CENTS } from '../public/money.js';

export class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

const text = (v, label, { required = false, max = 4000 } = {}) => {
  const s = String(v ?? '').trim();
  if (required && !s) fail(`${label} is required.`);
  if (s.length > max) fail(`${label} is too long.`);
  return s;
};
const int = (v, label, min, max) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) fail(`${label} is not a valid value.`);
  return v;
};
const date = (v, label) => {
  const ok = /^\d{4}-\d\d-\d\d$/.test(v ?? '') && !Number.isNaN(Date.parse(v + 'T00:00:00Z'))
    && new Date(v + 'T00:00:00Z').toISOString().startsWith(v);
  if (!ok) fail(`${label} is not a valid date.`);
  return v;
};

export function makeBooks(db) {
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const need = (table, id, label) => get(`SELECT * FROM ${table} WHERE id = ?`, id ?? null) ?? fail(`${label} not found.`);
  const insert = (table, row) => {
    const k = Object.keys(row);
    return Number(run(`INSERT INTO ${table} (${k}) VALUES (${k.map(() => '?')})`, ...Object.values(row)).lastInsertRowid);
  };
  const update = (table, id, row) =>
    run(`UPDATE ${table} SET ${Object.keys(row).map((k) => k + ' = ?')} WHERE id = ?`, ...Object.values(row), id);
  const save = (table, id, row, label) => {
    if (id == null) return insert(table, row);
    need(table, id, label);
    update(table, id, row);
    return id;
  };

  // ---- settings ----
  const settings = () => {
    const s = { ...DEFAULT_SETTINGS };
    for (const { key, value } of all('SELECT * FROM settings')) if (key in s) s[key] = JSON.parse(value);
    return s;
  };
  const putSetting = (k, v) => run('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v));
  function saveSettings(b) {
    const s = { ...settings(), ...b };
    const out = {};
    for (const k of ['business_name', 'owner', 'address', 'email', 'phone', 'license', 'invoice_notes', 'payment_info']) out[k] = text(s[k], k);
    out.invoice_prefix = text(s.invoice_prefix, 'Invoice prefix', { max: 20 });
    out.next_number = int(s.next_number, 'Next invoice number', 1, 999_999_999);
    out.terms_days = int(s.terms_days, 'Payment terms', 0, 365);
    out.tax_rate = int(s.tax_rate, 'Sales tax rate', 0, 100_000);
    out.reserve_pct = int(s.reserve_pct, 'Tax set-aside', 0, 100);
    out.logo = String(s.logo ?? '');
    if (out.logo && (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(out.logo) || out.logo.length > 2_000_000)) fail('Logo must be a PNG or JPEG under 1.4 MB.');
    tx(db, () => { for (const [k, v] of Object.entries(out)) putSetting(k, v); });
    return settings();
  }

  // ---- clients, jobs, categories ----
  const saveClient = (id, b) => save('clients', id, {
    name: text(b.name, 'Name', { required: true, max: 200 }), contact: text(b.contact, 'Contact'), email: text(b.email, 'Email'),
    phone: text(b.phone, 'Phone'), address: text(b.address, 'Address'), notes: text(b.notes, 'Notes'),
    rate: int(b.rate ?? 0, 'Hourly rate', 0, MAX_CENTS),
  }, 'Client');

  function deleteClient(id) {
    need('clients', id, 'Client');
    if (['invoices', 'jobs', 'time_entries', 'other_income', 'contracts', 'trips'].some((t) => get(`SELECT 1 FROM ${t} WHERE client_id = ?`, id))) fail('This client has invoices, jobs, hours, income, contracts or trips, so it has to stay on the books.');
    run('DELETE FROM clients WHERE id = ?', id);
  }

  function saveJob(id, b) {
    need('clients', b.client_id, 'Client');
    if (id != null && need('jobs', id, 'Job').client_id !== b.client_id
      && ['invoices', 'time_entries', 'other_income', 'contracts', 'trips'].some((t) => get(`SELECT 1 FROM ${t} WHERE job_id = ?`, id))) fail('This job already has invoices, hours, income, contracts or trips, so its client cannot change.');
    if (!['active', 'done'].includes(b.status ?? 'active')) fail('Status is not valid.');
    return save('jobs', id, {
      client_id: b.client_id, name: text(b.name, 'Job name', { required: true, max: 200 }), address: text(b.address, 'Address'),
      status: b.status ?? 'active', notes: text(b.notes, 'Notes'),
    }, 'Job');
  }
  function deleteJob(id) {
    need('jobs', id, 'Job');
    if (['invoices', 'expenses', 'time_entries', 'other_income', 'contracts', 'trips'].some((t) => get(`SELECT 1 FROM ${t} WHERE job_id = ?`, id))) fail('This job has invoices, expenses, hours, income, contracts or trips. Mark it done instead.');
    run('DELETE FROM jobs WHERE id = ?', id);
  }

  function saveCategory(id, b) {
    const name = text(b.name, 'Name', { required: true, max: 100 });
    if (get('SELECT 1 FROM categories WHERE name = ? AND id IS NOT ?', name, id ?? null)) fail('That category already exists.');
    return save('categories', id, { name, line: text(b.line, 'Schedule C line', { max: 10 }), deductible_pct: int(b.deductible_pct, 'Deductible %', 0, 100) }, 'Category');
  }
  function deleteCategory(id) {
    need('categories', id, 'Category');
    if (get('SELECT 1 FROM expenses WHERE category_id = ?', id)) fail('This category has expenses in it. Rename it or move them first.');
    run('DELETE FROM categories WHERE id = ?', id);
  }

  // Buckets are a pick list. Time entries store the bucket's name, so billed hours and invoices never change.
  const buckets = () => all('SELECT * FROM buckets ORDER BY name COLLATE NOCASE');
  const saveBucket = (id, b) => tx(db, () => {
    const name = text(b.name, 'Name', { required: true, max: 60 });
    if (get('SELECT 1 FROM buckets WHERE name = ? AND id IS NOT ?', name, id ?? null)) fail('That bucket already exists.');
    if (id == null) return insert('buckets', { name });
    const old = need('buckets', id, 'Bucket');
    update('buckets', id, { name });
    // Renaming carries over to hours not billed yet.
    run('UPDATE time_entries SET bucket = ? WHERE invoice_id IS NULL AND bucket = ? COLLATE NOCASE', name, old.name);
    return id;
  });
  function deleteBucket(id) {
    need('buckets', id, 'Bucket');
    run('DELETE FROM buckets WHERE id = ?', id);
  }

  // ---- invoices ----
  const INVOICE_SQL = `SELECT i.*, c.name AS client, c.email AS client_email, j.name AS job,
      COALESCE((SELECT SUM(amount) FROM payments p WHERE p.invoice_id = i.id), 0) AS paid
    FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN jobs j ON j.id = i.job_id`;

  function decorate(i) {
    i.balance = i.status === 'sent' ? i.total - i.paid : 0;
    i.state = i.status !== 'sent' ? i.status
      : i.balance <= 0 ? 'paid'
      : i.due_date < localDate() ? 'overdue'
      : i.paid > 0 ? 'partial' : 'sent';
    return i;
  }
  const invoices = () => all(`${INVOICE_SQL} ORDER BY i.issue_date DESC, i.id DESC`).map((i) => {
    delete i.snapshot;
    return decorate(i);
  });
  function invoice(id) {
    const i = decorate(get(`${INVOICE_SQL} WHERE i.id = ?`, id) ?? fail('Invoice not found.'));
    i.items = all('SELECT description, qty, unit, rate, taxable, amount FROM invoice_items WHERE invoice_id = ? ORDER BY id', id);
    i.payments = all('SELECT * FROM payments WHERE invoice_id = ? ORDER BY date, id', id);
    i.hours = get('SELECT COALESCE(SUM(hours),0) AS h FROM time_entries WHERE invoice_id = ?', id).h;
    // Sent invoices keep the names, addresses and payment details they went out with.
    const snap = i.snapshot ? JSON.parse(i.snapshot) : makeSnapshot(i);
    delete i.snapshot;
    i.from = snap.from;
    i.to = snap.to;
    return i;
  }
  function makeSnapshot(i) {
    const s = settings();
    const c = need('clients', i.client_id, 'Client');
    const pick = (o, ...k) => Object.fromEntries(k.map((x) => [x, o[x]]));
    return {
      from: pick(s, 'business_name', 'owner', 'address', 'email', 'phone', 'license', 'logo', 'payment_info'),
      to: { ...pick(c, 'name', 'contact', 'email', 'phone', 'address'), job: i.job_id ? pick(need('jobs', i.job_id, 'Job'), 'name', 'address') : null },
    };
  }

  const saveInvoice = (id, b) => tx(db, () => writeInvoice(id, b));
  function writeInvoice(id, b) {
    need('clients', b.client_id, 'Client');
    if (b.job_id != null && need('jobs', b.job_id, 'Job').client_id !== b.client_id) fail('That job belongs to a different client.');
    if (!Array.isArray(b.items) || !b.items.length) fail('Add at least one line item.');
    if (b.items.length > 200) fail('Too many line items.');
    const items = b.items.map((it, n) => ({
      description: text(it.description, `Line ${n + 1} description`, { required: true }),
      qty: int(it.qty, `Line ${n + 1} quantity`, 0, MAX_QTY), unit: text(it.unit, 'Unit', { max: 20 }),
      rate: int(it.rate, `Line ${n + 1} rate`, -MAX_CENTS, MAX_CENTS), taxable: it.taxable ? 1 : 0,
    }));
    const tax_rate = int(b.tax_rate, 'Sales tax rate', 0, 100_000);
    const totals = invoiceTotals(items, tax_rate);
    if (totals.total < 0) fail('The invoice total cannot be negative.');
    const row = {
      client_id: b.client_id, job_id: b.job_id ?? null, issue_date: date(b.issue_date, 'Invoice date'), due_date: date(b.due_date, 'Due date'),
      po: text(b.po, 'PO number', { max: 60 }), notes: text(b.notes, 'Notes'), tax_rate, ...totals,
    };
    if (row.due_date < row.issue_date) fail('The due date is before the invoice date.');
    // A typed number (e.g. from an old invoice) is used as-is; automatic numbering skips over it.
    const custom = text(b.number, 'Invoice number', { max: 40 });
    if (custom && get('SELECT 1 FROM invoices WHERE number = ? AND id IS NOT ?', custom, id ?? null)) fail(`There is already an invoice numbered ${custom}.`);
    const isNew = id == null;
    if (isNew) {
      if (custom) row.number = custom;
      else {
        const s = settings();
        let n = s.next_number;
        while (get('SELECT 1 FROM invoices WHERE number = ?', s.invoice_prefix + n)) n++;
        row.number = s.invoice_prefix + n;
        putSetting('next_number', n + 1);
      }
      id = insert('invoices', row);
    } else {
      const old = need('invoices', id, 'Invoice');
      if (!['draft', 'sent'].includes(old.status)) fail('A void or written-off invoice cannot be edited.');
      if (get('SELECT 1 FROM payments WHERE invoice_id = ?', id)) fail('This invoice has payments. Remove them before editing it.');
      if (old.client_id !== row.client_id && get('SELECT 1 FROM time_entries WHERE invoice_id = ?', id)) fail('This invoice was made from logged hours, so its client cannot change.');
      if (custom) row.number = custom;
      if (old.status === 'sent') row.snapshot = JSON.stringify(makeSnapshot(row));
      update('invoices', id, row);
      run('DELETE FROM invoice_items WHERE invoice_id = ?', id);
    }
    for (const it of items) insert('invoice_items', { invoice_id: id, ...it, amount: lineAmount(it.qty, it.rate) });
    // Entering an old invoice: mark it sent, and optionally paid in full, in the same step.
    if (isNew && (b.past === 'sent' || b.past === 'paid')) {
      update('invoices', id, { status: 'sent', snapshot: JSON.stringify(makeSnapshot(row)) });
      if (b.past === 'paid' && totals.total > 0) {
        const paid = date(b.paid_date, 'Paid date');
        if (paid < row.issue_date) fail('The paid date is before the invoice date.');
        insert('payments', { invoice_id: id, date: paid, amount: totals.total, method: text(b.paid_method, 'Method', { max: 40 }), reference: '' });
      }
    }
    return id;
  }

  function setStatus(id, action) {
    return tx(db, () => {
      const i = need('invoices', id, 'Invoice');
      const paid = get('SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE invoice_id = ?', id).n;
      const moves = { send: ['draft', 'sent'], unsend: ['sent', 'draft'], void: ['sent', 'void'], writeoff: ['sent', 'writeoff'], reopen: ['void writeoff', 'sent'] };
      const [from, to] = moves[action] ?? fail('Unknown action.');
      if (!from.split(' ').includes(i.status)) fail(`This invoice is ${i.status}, so that cannot be done.`);
      if (paid && ['unsend', 'void'].includes(action)) fail('This invoice has payments. Remove them first, or write off the rest.');
      if (action === 'writeoff' && paid >= i.total) fail('This invoice is already paid in full.');
      const row = { status: to };
      if (action === 'void') run('UPDATE time_entries SET invoice_id = NULL WHERE invoice_id = ?', id); // hours can be billed again
      if (action === 'send') row.snapshot = JSON.stringify(makeSnapshot(i));
      if (action === 'unsend') row.snapshot = null;
      update('invoices', id, row);
    });
  }
  function deleteInvoice(id) {
    if (need('invoices', id, 'Invoice').status !== 'draft') fail('Only drafts can be deleted. Void this invoice instead.');
    tx(db, () => {
      run('UPDATE time_entries SET invoice_id = NULL WHERE invoice_id = ?', id);
      run('DELETE FROM invoices WHERE id = ?', id);
    });
  }

  function addPayment(id, b) {
    return tx(db, () => {
      const i = need('invoices', id, 'Invoice');
      if (i.status !== 'sent') fail('Mark the invoice as sent before recording a payment.');
      const amount = int(b.amount, 'Amount', 1, 1e12);
      const paid = get('SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE invoice_id = ?', id).n;
      if (paid + amount > i.total) fail('That is more than the balance due.');
      return insert('payments', { invoice_id: id, date: date(b.date, 'Date'), amount, method: text(b.method, 'Method', { max: 40 }), reference: text(b.reference, 'Reference', { max: 100 }) });
    });
  }
  const payment = (id) => need('payments', id, 'Payment');
  const setPaymentFile = (id, file, name) => update('payments', id, { file, file_name: name });
  function deletePayment(id) {
    const p = need('payments', id, 'Payment');
    if (need('invoices', p.invoice_id, 'Invoice').status !== 'sent') fail('Reopen the invoice before removing a payment.');
    run('DELETE FROM payments WHERE id = ?', id);
  }

  // ---- expenses ----
  const expenses = () => all(`SELECT e.*, c.name AS category, j.name AS job FROM expenses e
    JOIN categories c ON c.id = e.category_id LEFT JOIN jobs j ON j.id = e.job_id ORDER BY e.date DESC, e.id DESC`);
  function saveExpense(id, b) {
    need('categories', b.category_id, 'Category');
    if (b.job_id != null) need('jobs', b.job_id, 'Job');
    const amount = int(b.amount, 'Amount', -1e11, 1e11); // negative = refund
    if (!amount) fail('Amount cannot be zero.');
    return save('expenses', id, {
      date: date(b.date, 'Date'), vendor: text(b.vendor, 'Vendor', { required: true, max: 200 }), category_id: b.category_id, amount,
      job_id: b.job_id ?? null, method: text(b.method, 'Paid with', { max: 40 }), notes: text(b.notes, 'Notes'),
    }, 'Expense');
  }
  const expense = (id) => need('expenses', id, 'Expense');
  const setReceipt = (id, file, name) => update('expenses', id, { receipt: file, receipt_name: name });
  const deleteExpense = (id) => run('DELETE FROM expenses WHERE id = ?', expense(id).id);

  // ---- time log ----
  const time = () => all(`SELECT t.*, c.name AS client, j.name AS job, i.number AS invoice, i.status AS invoice_status FROM time_entries t
    JOIN clients c ON c.id = t.client_id LEFT JOIN jobs j ON j.id = t.job_id LEFT JOIN invoices i ON i.id = t.invoice_id
    ORDER BY t.date DESC, t.id DESC`);
  const unbilledOnly = (id) => {
    if (need('time_entries', id, 'Time entry').invoice_id) fail('These hours are already on an invoice. Delete that draft invoice to change them.');
  };
  function saveTime(id, b) {
    need('clients', b.client_id, 'Client');
    if (b.job_id != null && need('jobs', b.job_id, 'Job').client_id !== b.client_id) fail('That job belongs to a different client.');
    if (id != null) unbilledOnly(id);
    const row = {
      date: date(b.date, 'Date'), client_id: b.client_id, job_id: b.job_id ?? null,
      bucket: text(b.bucket, 'Bucket', { required: true, max: 60 }), hours: int(b.hours, 'Hours', 1, 1_000_000),
      rate: int(b.rate, 'Rate', 0, MAX_CENTS), notes: text(b.notes, 'Notes'),
    };
    return tx(db, () => {
      run('INSERT OR IGNORE INTO buckets (name) VALUES (?)', row.bucket);
      return save('time_entries', id, row, 'Time entry');
    });
  }
  const deleteTime = (id) => { unbilledOnly(id); run('DELETE FROM time_entries WHERE id = ?', id); };

  // Turns a client's unbilled hours in a date range into a draft invoice: one line per bucket and rate.
  function billTime(b) {
    return tx(db, () => {
      need('clients', b.client_id, 'Client');
      const from = b.from ? date(b.from, 'From') : '0000-00-00', to = date(b.to, 'To');
      const rows = all(`SELECT * FROM time_entries WHERE client_id = ? AND invoice_id IS NULL AND date BETWEEN ? AND ?
        ORDER BY bucket COLLATE NOCASE, rate DESC, date`, b.client_id, from, to);
      if (!rows.length) fail('There are no unbilled hours for this client in those dates.');
      const first = rows.reduce((a, r) => (r.date < a ? r.date : a), rows[0].date);
      const last = rows.reduce((a, r) => (r.date > a ? r.date : a), rows[0].date);
      const period = first.slice(0, 7) === last.slice(0, 7) ? monthName(first) : `${fmtDate(first)} – ${fmtDate(last)}`;
      const lines = new Map();
      for (const r of rows) {
        const k = r.bucket + '\n' + r.rate;
        const l = lines.get(k) ?? { description: `${r.bucket} – ${period}`, qty: 0, unit: 'hr', rate: r.rate, taxable: 0 };
        l.qty += r.hours;
        lines.set(k, l);
      }
      const jobs = new Set(rows.map((r) => r.job_id));
      const s = settings(), today = localDate();
      const id = writeInvoice(null, {
        client_id: b.client_id, job_id: jobs.size === 1 ? rows[0].job_id : null, issue_date: today,
        due_date: addDays(today, s.terms_days), tax_rate: s.tax_rate, notes: s.invoice_notes, po: '', items: [...lines.values()],
      });
      const mark = db.prepare('UPDATE time_entries SET invoice_id = ? WHERE id = ?');
      for (const r of rows) mark.run(id, r.id);
      return id;
    });
  }

  // ---- other income ----
  const income = () => all(`SELECT o.*, c.name AS client, j.name AS job FROM other_income o
    LEFT JOIN clients c ON c.id = o.client_id LEFT JOIN jobs j ON j.id = o.job_id ORDER BY o.date DESC, o.id DESC`);
  function saveIncome(id, b) {
    if (b.client_id != null) need('clients', b.client_id, 'Client');
    if (b.job_id != null && need('jobs', b.job_id, 'Job').client_id !== b.client_id) fail('That job belongs to a different client.');
    return save('other_income', id, {
      date: date(b.date, 'Date received'), client_id: b.client_id ?? null, job_id: b.job_id ?? null,
      description: text(b.description, 'Description', { required: true, max: 300 }), amount: int(b.amount, 'Amount', 1, 1e11),
      method: text(b.method, 'Paid by', { max: 40 }), reference: text(b.reference, 'Reference', { max: 100 }), notes: text(b.notes, 'Notes'),
    }, 'Income');
  }
  const incomeItem = (id) => need('other_income', id, 'Income');
  const setIncomeFile = (id, file, name) => update('other_income', id, { file, file_name: name });
  const deleteIncome = (id) => run('DELETE FROM other_income WHERE id = ?', incomeItem(id).id);

  // ---- mileage ----
  // A trip uses the newest rate that started on or before its date.
  const rateOn = (day) => get('SELECT rate FROM mileage_rate_starts WHERE start <= ? ORDER BY start DESC LIMIT 1', day)?.rate ?? 0;
  const mileageRates = () => all('SELECT * FROM mileage_rate_starts ORDER BY start DESC');
  // b.old is the start date being edited, if any.
  const saveMileageRate = (b) => tx(db, () => {
    const start = date(b.start, 'Starts on'), rate = int(b.rate, 'Rate', 0, 10_000);
    if (b.old && b.old !== start) run('DELETE FROM mileage_rate_starts WHERE start = ?', b.old);
    run('INSERT INTO mileage_rate_starts VALUES (?, ?) ON CONFLICT(start) DO UPDATE SET rate = excluded.rate', start, rate);
  });
  const deleteMileageRate = (start) => {
    if (!get('SELECT 1 FROM mileage_rate_starts WHERE start = ?', start)) fail('Rate not found.');
    run('DELETE FROM mileage_rate_starts WHERE start = ?', start);
  };
  // Total miles in tenths, and the deduction in cents: tenths of a mile x tenths of a cent / 100.
  const tripMiles = (t) => t.miles * (t.round_trip ? 2 : 1);
  const tripDeduction = (t, rate = rateOn(t.date)) => divRound(tripMiles(t) * rate, 100);
  const trips = () => all(`SELECT t.*, c.name AS client, j.name AS job FROM trips t
    LEFT JOIN clients c ON c.id = t.client_id LEFT JOIN jobs j ON j.id = t.job_id ORDER BY t.date DESC, t.id DESC`)
    .map((t) => { const rate = rateOn(t.date); return { ...t, total_miles: tripMiles(t), rate, deduction: tripDeduction(t, rate) }; });
  function saveTrip(id, b) {
    if (b.client_id != null) need('clients', b.client_id, 'Client');
    if (b.job_id != null && need('jobs', b.job_id, 'Job').client_id !== b.client_id) fail('That job belongs to a different client.');
    return save('trips', id, {
      date: date(b.date, 'Date'), client_id: b.client_id ?? null, job_id: b.job_id ?? null,
      purpose: text(b.purpose, 'Business purpose', { required: true, max: 300 }),
      start: text(b.start, 'From', { max: 200 }), dest: text(b.dest, 'To', { max: 200 }),
      miles: int(b.miles, 'Miles', 1, 100_000), round_trip: b.round_trip ? 1 : 0, notes: text(b.notes, 'Notes'),
    }, 'Trip');
  }
  const deleteTrip = (id) => run('DELETE FROM trips WHERE id = ?', need('trips', id, 'Trip').id);

  // ---- contracts ----
  const contracts = () => all(`SELECT k.*, c.name AS client, j.name AS job FROM contracts k
    JOIN clients c ON c.id = k.client_id LEFT JOIN jobs j ON j.id = k.job_id
    ORDER BY COALESCE(k.signed, k.start_date, '') DESC, k.id DESC`);
  const contract = (id) => need('contracts', id, 'Contract');
  function saveContract(id, b) {
    need('clients', b.client_id, 'Client');
    if (b.job_id != null && need('jobs', b.job_id, 'Job').client_id !== b.client_id) fail('That job belongs to a different client.');
    const optDate = (v, label) => (v ? date(v, label) : null);
    const row = {
      client_id: b.client_id, job_id: b.job_id ?? null, title: text(b.title, 'Title', { required: true, max: 200 }),
      signed: optDate(b.signed, 'Date signed'), start_date: optDate(b.start_date, 'Start date'), end_date: optDate(b.end_date, 'End date'),
      notes: text(b.notes, 'Notes'),
    };
    if (row.start_date && row.end_date && row.end_date < row.start_date) fail('End date is before the start date.');
    return save('contracts', id, row, 'Contract');
  }
  const setContractFile = (id, file, name) => update('contracts', id, { file, file_name: name });
  const deleteContract = (id) => run('DELETE FROM contracts WHERE id = ?', contract(id).id);

  // Every dollar received, in one shape: invoice payments (split from their sales tax) plus other income.
  const moneyIn = () => [
    ...receipts().map((r) => ({ ...r, kind: 'Invoice payment', description: '' })),
    ...income().map((o) => ({ ...o, kind: 'Other income', number: '', income: o.amount, tax_part: 0 })),
  ];

  // ---- reports (cash basis) ----
  // Splits each payment into income and sales tax. The split is cumulative per invoice so
  // rounding never drifts: a fully paid invoice allocates exactly its own tax.
  function receipts() {
    const rows = all(`SELECT p.*, i.number, i.total, i.tax, i.job_id, i.client_id, c.name AS client FROM payments p
      JOIN invoices i ON i.id = p.invoice_id JOIN clients c ON c.id = i.client_id ORDER BY p.invoice_id, p.date, p.id`);
    let inv, cum;
    for (const r of rows) {
      if (r.invoice_id !== inv) { inv = r.invoice_id; cum = 0; }
      const taxAt = (n) => Number((BigInt(n) * BigInt(r.tax) * 2n + BigInt(r.total)) / (2n * BigInt(r.total)));
      r.tax_part = taxAt(cum + r.amount) - taxAt(cum);
      cum += r.amount;
      r.income = r.amount - r.tax_part;
    }
    return rows;
  }

  function yearReport(year) {
    const y = String(year);
    const months = Array.from({ length: 12 }, () => ({ income: 0, expenses: 0, deductible: 0 }));
    const cats = new Map();
    const byClient = new Map();
    let salesTax = 0;
    for (const r of moneyIn()) {
      if (!r.date.startsWith(y + '-')) continue;
      months[+r.date.slice(5, 7) - 1].income += r.income;
      salesTax += r.tax_part;
      const k = r.client_id ?? 0;
      byClient.set(k, { client: r.client ?? 'No client', income: (byClient.get(k)?.income ?? 0) + r.income });
    }
    for (const e of all(`SELECT e.date, e.amount, c.id, c.name, c.line, c.deductible_pct FROM expenses e JOIN categories c ON c.id = e.category_id WHERE e.date LIKE ?`, y + '-%')) {
      const m = months[+e.date.slice(5, 7) - 1];
      const c = cats.get(e.id) ?? { name: e.name, line: e.line, pct: e.deductible_pct, spent: 0, deductible: 0 };
      const ded = divRound(e.amount * e.deductible_pct, 100);
      c.spent += e.amount; c.deductible += ded;
      m.expenses += e.amount; m.deductible += ded;
      cats.set(e.id, c);
    }
    // Standard-rate mileage is a deduction, not cash spent.
    const mileage = { miles: 0, deduction: 0, trips: 0, byRate: [] }; // byRate: [{rate, miles}] in date order
    for (const t of all('SELECT * FROM trips WHERE date LIKE ? ORDER BY date', y + '-%')) {
      const rate = rateOn(t.date), ded = tripDeduction(t, rate);
      months[+t.date.slice(5, 7) - 1].deductible += ded;
      mileage.miles += tripMiles(t); mileage.deduction += ded; mileage.trips++;
      const g = mileage.byRate.find((x) => x.rate === rate) ?? mileage.byRate[mileage.byRate.push({ rate, miles: 0 }) - 1];
      g.miles += tripMiles(t);
    }
    if (mileage.trips) cats.set('mileage', { name: `Business mileage (${mileage.byRate.map((g) => `${g.miles / 10} mi at ${g.rate / 10}¢`).join(', ')})`, line: '9', pct: 100, spent: 0, deductible: mileage.deduction });
    const sum =(k, from = 0, to = 12) => months.slice(from, to).reduce((a, m) => a + m[k], 0);
    const { reserve_pct } = settings();
    const reserve = (p) => divRound(Math.max(p, 0) * reserve_pct, 100);
    const income = sum('income'), spent = sum('expenses'), deductible = sum('deductible');
    const ny = +year + 1;
    // IRS estimated-tax periods are not calendar quarters. Reserve is cumulative so a loss in one period offsets the next.
    let prior = 0;
    const periods = [['Jan – Mar', 0, 3, `Apr 15, ${year}`], ['Apr – May', 3, 5, `Jun 15, ${year}`], ['Jun – Aug', 5, 8, `Sep 15, ${year}`], ['Sep – Dec', 8, 12, `Jan 15, ${ny}`]]
      .map(([label, a, b, due]) => {
        const cum = reserve(sum('income', 0, b) - sum('deductible', 0, b));
        const r = { label, due, profit: sum('income', a, b) - sum('deductible', a, b), reserve: cum - prior };
        prior = cum;
        return r;
      });
    return {
      year: +year, months, income, spent, deductible, salesTax, net: income - spent, taxable: income - deductible,
      reserve: reserve(income - deductible), reserve_pct, periods, mileage,
      categories: [...cats.values()].sort((a, b) => a.line.localeCompare(b.line, 'en', { numeric: true }) || a.name.localeCompare(b.name)),
      clients: [...byClient.values()].sort((a, b) => b.income - a.income),
    };
  }

  function aging() {
    const today = Date.parse(localDate());
    const rows = new Map();
    for (const i of invoices()) {
      if (i.balance <= 0) continue;
      const late = Math.round((today - Date.parse(i.due_date)) / 864e5);
      const b = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
      const r = rows.get(i.client_id) ?? { client: i.client, buckets: [0, 0, 0, 0, 0], total: 0 };
      r.buckets[b] += i.balance; r.total += i.balance;
      rows.set(i.client_id, r);
    }
    return [...rows.values()].sort((a, b) => b.total - a.total);
  }

  function jobs() {
    const collected = new Map();
    for (const r of moneyIn()) if (r.job_id) collected.set(r.job_id, (collected.get(r.job_id) ?? 0) + r.income);
    return all(`SELECT j.*, c.name AS client,
        COALESCE((SELECT SUM(subtotal) FROM invoices i WHERE i.job_id = j.id AND i.status IN ('sent','writeoff')), 0) AS invoiced,
        COALESCE((SELECT SUM(amount) FROM expenses e WHERE e.job_id = j.id), 0) AS expenses
      FROM jobs j JOIN clients c ON c.id = j.client_id ORDER BY j.status, j.name COLLATE NOCASE`)
      .map((j) => ({ ...j, collected: collected.get(j.id) ?? 0, profit: (collected.get(j.id) ?? 0) - j.expenses }));
  }

  const years = () => {
    const set = new Set([+localDate().slice(0, 4)]);
    for (const { y } of all(`SELECT DISTINCT substr(date,1,4) AS y FROM payments UNION SELECT DISTINCT substr(date,1,4) FROM expenses UNION SELECT DISTINCT substr(issue_date,1,4) FROM invoices UNION SELECT DISTINCT substr(date,1,4) FROM time_entries UNION SELECT DISTINCT substr(date,1,4) FROM other_income UNION SELECT DISTINCT substr(date,1,4) FROM trips`)) set.add(+y);
    return [...set].sort((a, b) => b - a);
  };

  return {
    settings, saveSettings,
    clients: () => all('SELECT * FROM clients ORDER BY name COLLATE NOCASE'), saveClient, deleteClient,
    jobs, saveJob, deleteJob,
    categories: () => all('SELECT * FROM categories ORDER BY name COLLATE NOCASE'), saveCategory, deleteCategory, buckets, saveBucket, deleteBucket,
    invoices, invoice, saveInvoice, setStatus, deleteInvoice, addPayment, payment, setPaymentFile, deletePayment,
    expenses, expense, saveExpense, setReceipt, deleteExpense,
    time, saveTime, deleteTime, billTime,
    income, incomeItem, saveIncome, setIncomeFile, deleteIncome, moneyIn,
    contracts, contract, saveContract, setContractFile, deleteContract,
    trips, saveTrip, deleteTrip, rateOn, mileageRates, saveMileageRate, deleteMileageRate,
    receipts, yearReport, aging, years,
  };
}
