import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { parseHours, parseDecimal, lineAmount, invoiceTotals, fmtMoney, fmtDecimal, addDays, divRound } from '../public/money.js';

test('money parsing and math are exact', () => {
  assert.equal(parseDecimal('$1,234.56', 2), 123456);
  assert.equal(parseDecimal('-5', 2), -500);
  assert.equal(parseDecimal('.5', 2), 50);
  assert.equal(parseDecimal('1.005', 2), null);
  assert.equal(parseDecimal('1,23', 2), null);
  assert.equal(parseDecimal('abc', 2), null);
  assert.equal(parseDecimal('', 2), null);
  assert.equal(parseDecimal('8.875', 3), 8875);
  assert.equal(parseHours('1:30'), 1500);
  assert.equal(parseHours('0:20'), 333);
  assert.equal(parseHours('7.25'), 7250);
  assert.equal(parseHours('1:75'), null);
  assert.equal(lineAmount(1500, 3333), 5000); // 1.5 x 33.33 = 49.995
  assert.equal(divRound(-5, 10), -1);
  assert.equal(fmtMoney(-123456), '-$1,234.56');
  assert.equal(fmtDecimal(2500, 3), '2.5');
  assert.equal(fmtDecimal(8875, 3), '8.875');
  assert.equal(addDays('2026-12-15', 30), '2027-01-14');
  assert.deepEqual(invoiceTotals([{ qty: 1000, rate: 10000, taxable: 1 }, { qty: 2000, rate: 5000, taxable: 0 }], 8875), { subtotal: 20000, tax: 888, total: 20888 });
});

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-test-'));
  const app = createApp(dir);
  t.after(async () => {
    if (app.server.listening) { app.server.closeAllConnections(); await new Promise((r) => app.server.close(r)); } else app.server.emit('close');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  return { ...app, dir };
}
const draft = (client_id, extra = {}) => ({
  client_id, issue_date: '2026-01-10', due_date: '2026-02-09', tax_rate: 7000,
  items: [{ description: 'Work', qty: 1000, rate: 10001, taxable: 1 }], ...extra,
});

test('invoice lifecycle', (t) => {
  const { books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme' });
  const id = b.saveInvoice(null, draft(c));
  assert.equal(b.invoice(id).number, 'INV-1001');
  assert.equal(b.invoice(id).total, 10701);
  assert.throws(() => b.addPayment(id, { date: '2026-01-20', amount: 100 }), /sent/);
  b.setStatus(id, 'send');
  assert.throws(() => b.deleteInvoice(id), /drafts/);
  b.saveClient(c, { name: 'Renamed' });
  assert.equal(b.invoice(id).to.name, 'Acme'); // sent invoice keeps its bill-to
  const p = b.addPayment(id, { date: '2026-01-20', amount: 5000 });
  assert.throws(() => b.addPayment(id, { date: '2026-01-20', amount: 5702 }), /balance/);
  assert.throws(() => b.saveInvoice(id, draft(c)), /payments/);
  assert.throws(() => b.setStatus(id, 'void'), /payments/);
  b.setStatus(id, 'writeoff');
  assert.equal(b.invoice(id).balance, 0);
  assert.throws(() => b.deletePayment(p), /Reopen/);
  b.setStatus(id, 'reopen');
  assert.equal(b.invoice(id).balance, 5701);
  assert.throws(() => b.saveInvoice(null, draft(c, { due_date: '2026-02-30' })), /valid date/);
  assert.throws(() => b.saveInvoice(null, draft(c, { items: [{ description: 'x', qty: 1.5, rate: 1 }] })), /quantity/);
  assert.equal(b.settings().next_number, 1002); // failed saves do not burn numbers
  b.saveSettings({ next_number: 1001 });
  assert.equal(b.invoice(b.saveInvoice(null, draft(c))).number, 'INV-1002'); // never reuses a number
});

test('cash-basis report: sales tax is not income, splits add up across years', (t) => {
  const { books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme' });
  const job = b.saveJob(null, { client_id: c, name: 'Deck' });
  const id = b.saveInvoice(null, draft(c, { job_id: job }));
  b.setStatus(id, 'send');
  b.addPayment(id, { date: '2026-12-31', amount: 3333 });
  b.addPayment(id, { date: '2027-01-01', amount: 3333 });
  b.addPayment(id, { date: '2027-03-01', amount: 4035 });
  const meals = b.categories().find((x) => x.deductible_pct === 50);
  b.saveExpense(null, { date: '2027-01-05', vendor: 'Diner', category_id: meals.id, amount: 1001, job_id: job });
  const a = b.yearReport(2026), z = b.yearReport(2027);
  assert.equal(a.income + z.income, 10001);
  assert.equal(a.salesTax + z.salesTax, 700);
  assert.equal(z.spent, 1001);
  assert.equal(z.deductible, 501);
  assert.equal(z.periods.reduce((s, p) => s + p.reserve, 0), z.reserve);
  const j = b.jobs()[0];
  assert.equal(j.collected, 10001);
  assert.equal(j.profit, 9000);
});

test('http: origin checks, receipts, exports, escaping', async (t) => {
  const { server, books: b, dir } = fresh(t);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const w = (method, p, body, headers = {}) => fetch(base + p, { method, body, headers: { origin: base, 'x-fastbooks': '1', ...headers } });

  assert.equal((await fetch(base + '/api/clients', { method: 'POST', body: '{"name":"x"}' })).status, 403);
  assert.equal((await w('POST', '/api/clients', '{"name":"x"}', { origin: 'http://evil.test' })).status, 403);
  const c = (await (await w('POST', '/api/clients', JSON.stringify({ name: '<b>=cmd</b>' }))).json()).id;
  assert.equal((await w('POST', '/api/clients', '{"name":""}')).status, 400);
  assert.equal((await w('POST', '/api/clients', 'null')).status, 400);

  const inv = b.saveInvoice(null, draft(c));
  const page = await (await fetch(`${base}/invoices/${inv}/print`)).text();
  assert.ok(!page.includes('<b>=cmd'));

  const cat = b.categories()[0].id;
  const e = b.saveExpense(null, { date: '2026-03-01', vendor: '=HYPERLINK("x")', category_id: cat, amount: -500 });
  assert.equal((await w('PUT', `/api/expenses/${e}/receipt`, '<svg/>')).status, 400);
  assert.equal((await w('PUT', `/api/expenses/${e}/receipt`, '%PDF-1.4', { 'x-file-name': 'r.pdf' })).status, 200);
  assert.equal(await (await fetch(`${base}/receipts/${e}`)).text(), '%PDF-1.4');
  const out = await (await fetch(`${base}/export/expenses-2026.csv`)).text();
  assert.match(out, /"'=HYPERLINK/);
  assert.match(out, /,-5\.00,/);
  assert.equal((await fetch(base + '/export/invoices-2026.csv')).status, 200);
  assert.equal((await fetch(base + '/export/payments-2026.csv')).status, 200);
  assert.equal((await w('DELETE', `/api/expenses/${e}`)).status, 200);
  assert.equal(fs.readdirSync(path.join(dir, 'receipts')).length, 0);
  assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1);
  assert.equal((await fetch(base + '/../src/db.js')).status, 404);
});

test('a named private address (Tailscale) is allowed, nothing else is', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-test-'));
  const { server } = createApp(dir, { hosts: ['laptop.tail1234.ts.net'] });
  t.after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  // fetch() won't override Host, so use http.request directly.
  const http = await import('node:http');
  const send = (method, host, headers = {}, body = '') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: method === 'GET' ? '/api/ping' : '/api/clients', headers: { host, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(body);
  });
  const ts = 'https://laptop.tail1234.ts.net';
  assert.equal(await send('GET', 'laptop.tail1234.ts.net'), 200);
  assert.equal(await send('GET', 'evil.example'), 403);
  assert.equal(await send('POST', 'laptop.tail1234.ts.net', { origin: ts, 'x-fastbooks': '1' }, '{"name":"A"}'), 200);
  // Tailscale may pass the request on as localhost; the page's own origin is still accepted.
  assert.equal(await send('POST', `127.0.0.1:${port}`, { origin: ts, 'x-fastbooks': '1' }, '{"name":"B"}'), 200);
  assert.equal(await send('POST', 'laptop.tail1234.ts.net', { origin: 'https://evil.example', 'x-fastbooks': '1' }, '{"name":"C"}'), 403);
  assert.equal(await send('POST', 'laptop.tail1234.ts.net', { origin: ts }, '{"name":"D"}'), 403);
  assert.equal(await send('POST', 'laptop.tail1234.ts.net', { origin: 'null', 'x-fastbooks': '1' }, '{"name":"E"}'), 403);
});

test('contracts and income proof store files', async (t) => {
  const { server, books: b, dir } = fresh(t);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const w = (method, p, body, headers = {}) => fetch(base + p, { method, body, headers: { origin: base, 'x-fastbooks': '1', ...headers } });
  const docs = () => fs.readdirSync(path.join(dir, 'documents'));
  const c = b.saveClient(null, { name: 'Acme' });
  const other = b.saveClient(null, { name: 'Other' });
  const job = b.saveJob(null, { client_id: c, name: 'Platform' });

  assert.throws(() => b.saveContract(null, { client_id: c, title: ' ' }), /Title is required/);
  assert.throws(() => b.saveContract(null, { client_id: other, job_id: job, title: 'x' }), /different client/);
  assert.throws(() => b.saveContract(null, { client_id: c, title: 'x', start_date: '2026-05-01', end_date: '2026-04-01' }), /before the start/);
  const k = (await (await w('POST', '/api/contracts', JSON.stringify({ client_id: c, job_id: job, title: 'Consulting agreement', signed: '2026-01-05', start_date: '', end_date: '' }))).json()).id;
  assert.equal(b.contract(k).start_date, null);
  assert.equal((await w('PUT', `/api/contracts/${k}/file`, 'just text')).status, 400);
  assert.equal((await w('PUT', `/api/contracts/${k}/file`, '%PDF-1.7 v1', { 'x-file-name': encodeURIComponent('Acme MSA.pdf') })).status, 200);
  assert.equal((await w('PUT', `/api/contracts/${k}/file`, '%PDF-1.7 v2', { 'x-file-name': 'v2.pdf' })).status, 200);
  assert.equal(docs().length, 1); // the replaced file is removed
  const got = await fetch(`${base}/documents/contracts/${k}`);
  assert.equal(got.headers.get('content-type'), 'application/pdf');
  assert.equal(await got.text(), '%PDF-1.7 v2');
  assert.equal(b.contracts()[0].file_name, 'v2.pdf');
  // Word files download instead of opening
  const docx = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('....word/document.xml')]);
  assert.equal((await w('PUT', `/api/contracts/${k}/file`, docx, { 'x-file-name': 'SOW.docx' })).status, 200);
  assert.match((await fetch(`${base}/documents/contracts/${k}`)).headers.get('content-disposition'), /attachment; filename="SOW.docx"/);
  assert.throws(() => b.deleteClient(c), /contracts/);
  assert.throws(() => b.deleteJob(job), /contracts/);

  const inc = b.saveIncome(null, { date: '2026-12-05', client_id: c, description: 'Milestone bonus', amount: 100000 });
  assert.equal((await w('PUT', `/api/income/${inc}/file`, '%PDF-1.4 email', { 'x-file-name': 'Bonus email.pdf' })).status, 200);
  assert.equal(await (await fetch(`${base}/documents/income/${inc}`)).text(), '%PDF-1.4 email');
  b.saveIncome(inc, { date: '2026-12-05', client_id: c, description: 'Milestone bonus – Phase 2', amount: 100000 });
  assert.equal(b.incomeItem(inc).file_name, 'Bonus email.pdf'); // editing keeps the proof
  assert.equal(docs().length, 2);
  assert.equal((await w('DELETE', `/api/income/${inc}`)).status, 200);
  assert.equal((await w('DELETE', `/api/contracts/${k}`)).status, 200);
  assert.equal(docs().length, 0);
  assert.equal((await fetch(`${base}/documents/contracts/${k}`)).status, 400);

  // invoice payments take an attachment too
  const inv = b.saveInvoice(null, draft(c));
  b.setStatus(inv, 'send');
  const p = b.addPayment(inv, { date: '2026-02-01', amount: 5000, method: 'Check', reference: '1042' });
  assert.equal((await w('PUT', `/api/payments/${p}/file`, '<html>')).status, 400);
  assert.equal((await w('PUT', `/api/payments/${p}/file`, Buffer.from('ffd8ffe0 check photo', 'latin1').fill(0xff, 0, 1).fill(0xd8, 1, 2).fill(0xff, 2, 3), { 'x-file-name': 'check.jpg' })).status, 200);
  assert.equal(b.invoice(inv).payments[0].file_name, 'check.jpg');
  assert.equal((await fetch(`${base}/documents/payments/${p}`)).headers.get('content-type'), 'image/jpeg');
  assert.equal((await w('DELETE', `/api/payments/${p}/file`)).status, 200);
  assert.equal(b.invoice(inv).payments[0].file, null);
  assert.equal(docs().length, 0);
  assert.equal((await w('PUT', `/api/payments/${p}/file`, '%PDF-1.4', { 'x-file-name': 'remit.pdf' })).status, 200);
  assert.equal((await w('DELETE', `/api/payments/${p}`)).status, 200); // removing the payment removes its file
  assert.equal(docs().length, 0);
});

test('entering old invoices: own numbers, sent and paid in one step', (t) => {
  const { books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme' });
  const old = b.saveInvoice(null, draft(c, { number: '2024-017', issue_date: '2024-03-01', due_date: '2024-03-31', past: 'paid', paid_date: '2024-03-20', paid_method: 'Check' }));
  const i = b.invoice(old);
  assert.equal(i.number, '2024-017');
  assert.equal(i.state, 'paid');
  assert.equal(i.payments[0].date, '2024-03-20');
  assert.equal(b.yearReport(2024).income, 10001);
  assert.equal(b.settings().next_number, 1001); // typed numbers don't use up automatic ones
  assert.throws(() => b.saveInvoice(null, draft(c, { number: '2024-017' })), /already an invoice/);
  assert.throws(() => b.saveInvoice(null, draft(c, { past: 'paid', paid_date: '2026-01-01', issue_date: '2026-01-10' })), /before the invoice date/);
  assert.equal(b.invoices().length, 1); // the failed save left nothing behind
  assert.equal(b.invoice(b.saveInvoice(null, draft(c, { past: 'sent' }))).state, 'overdue');
});

test('time log becomes a monthly invoice grouped by bucket', (t) => {
  const { books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme', rate: 9500 });
  const other = b.saveClient(null, { name: 'Other' });
  const e = (date, bucket, hours, rate = 9500, client_id = c) => b.saveTime(null, { date, client_id, bucket, hours, rate });
  const first = e('2026-11-03', 'Development', 7500);
  e('2026-11-04', 'Development', 1250);
  e('2026-11-05', 'Meetings', 1000);
  e('2026-11-06', 'Meetings', 500, 0); // a free meeting gets its own line
  e('2026-12-01', 'Development', 2000); // outside the range
  e('2026-11-10', 'Development', 3000, 9500, other);
  assert.throws(() => b.billTime({ client_id: c, from: '2026-10-01', to: '2026-10-31' }), /no unbilled hours/);
  const id = b.billTime({ client_id: c, from: '2026-11-01', to: '2026-11-30' });
  const inv = b.invoice(id);
  assert.deepEqual(inv.items.map((l) => [l.description, l.qty, l.rate, l.amount]), [
    ['Development – November 2026', 8750, 9500, 83125],
    ['Meetings – November 2026', 1000, 9500, 9500],
    ['Meetings – November 2026', 500, 0, 0],
  ]);
  assert.equal(inv.hours, 10250);
  assert.throws(() => b.saveTime(first, { date: '2026-11-03', client_id: c, bucket: 'Dev', hours: 1000, rate: 1 }), /already on an invoice/);
  assert.throws(() => b.deleteTime(first), /already on an invoice/);
  assert.throws(() => b.saveInvoice(id, draft(other)), /client cannot change/);
  assert.throws(() => b.billTime({ client_id: c, from: '2026-11-01', to: '2026-11-30' }), /no unbilled/); // can't bill twice
  b.deleteInvoice(id); // deleting the draft frees the hours
  assert.equal(b.time().filter((x) => x.invoice_id).length, 0);
  const again = b.billTime({ client_id: c, to: '2026-12-31' });
  assert.match(b.invoice(again).items[0].description, /Nov 3, 2026 – Dec 1, 2026/);
  b.setStatus(again, 'send');
  b.setStatus(again, 'void'); // voiding also frees them
  assert.equal(b.time().filter((x) => x.invoice_id).length, 0);
  assert.throws(() => b.deleteClient(other), /hours/);
});

test('time buckets can be added, renamed and removed', (t) => {
  const { books: b } = fresh(t);
  const names = () => b.buckets().map((x) => x.name);
  assert.deepEqual(names(), ['Development', 'Meetings']);
  const c = b.saveClient(null, { name: 'Acme' });
  const support = b.saveBucket(null, { name: 'Support' });
  assert.throws(() => b.saveBucket(null, { name: 'support' }), /already exists/);
  assert.throws(() => b.saveBucket(null, { name: '  ' }), /Name is required/);
  const billed = b.saveTime(null, { date: '2026-11-03', client_id: c, bucket: 'Support', hours: 1000, rate: 100 });
  b.billTime({ client_id: c, to: '2026-11-30' });
  const open = b.saveTime(null, { date: '2026-12-01', client_id: c, bucket: 'support', hours: 1000, rate: 100 });
  b.saveBucket(support, { name: 'Production support' }); // renames unbilled hours only
  const bucketOf = (id) => b.time().find((x) => x.id === id).bucket;
  assert.equal(bucketOf(open), 'Production support');
  assert.equal(bucketOf(billed), 'Support');
  b.saveTime(null, { date: '2026-12-02', client_id: c, bucket: 'Travel', hours: 500, rate: 100 }); // a new name joins the list
  assert.deepEqual(names(), ['Development', 'Meetings', 'Production support', 'Travel']);
  b.deleteBucket(support);
  assert.equal(bucketOf(open), 'Production support'); // logged hours keep it
  assert.ok(!names().includes('Production support'));
});

test('upgrading adds buckets already used in logged hours', async (t) => {
  const { openDb } = await import('../src/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-mig-'));
  const v3 = openDb(dir, 3);
  v3.prepare("INSERT INTO clients (name) VALUES ('Kept')").run();
  v3.prepare("INSERT INTO time_entries (date, client_id, bucket, hours, rate) VALUES ('2026-11-03', 1, 'Code review', 1000, 100), ('2026-11-04', 1, 'meetings', 1000, 100)").run();
  v3.close();
  const { server, books: b } = createApp(dir);
  t.after(() => { server.emit('close'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.deepEqual(b.buckets().map((x) => x.name), ['Code review', 'Development', 'Meetings']);
});

test('mileage lowers taxable profit at the IRS rate, not cash profit', async (t) => {
  const { server, books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme' });
  b.saveIncome(null, { date: '2026-03-01', client_id: c, description: 'Bonus', amount: 100000 });
  assert.equal(b.rateOn('2026-06-30'), 725);
  assert.equal(b.rateOn('2026-07-01'), 760); // mid-year increase
  assert.equal(b.rateOn('2025-12-31'), 700);
  assert.equal(b.rateOn('2027-02-01'), 760); // until the new rate is entered
  assert.throws(() => b.saveTrip(null, { date: '2026-12-08', purpose: ' ', miles: 100 }), /Business purpose is required/);
  assert.throws(() => b.saveTrip(null, { date: '2026-12-08', purpose: 'x', miles: 0 }), /Miles/);
  const trip = b.saveTrip(null, { date: '2026-12-08', client_id: c, purpose: 'Planning meeting at Acme', start: 'Home office', dest: 'Acme HQ', miles: 234, round_trip: 1 });
  b.saveTrip(null, { date: '2026-04-02', purpose: 'Bank deposit', miles: 33 });
  b.saveTrip(null, { date: '2025-06-01', purpose: 'Last year', miles: 100 });
  const t1 = b.trips().find((x) => x.id === trip);
  assert.equal(t1.total_miles, 468); // 46.8 mi
  assert.equal(t1.deduction, 3557); // 46.8 x 76c = $35.57 (December, after the July increase)
  const r = b.yearReport(2026);
  assert.equal(r.mileage.miles, 501);
  assert.equal(r.mileage.deduction, 3557 + 239); // April: 3.3 x 72.5c = $2.39
  assert.equal(r.net, 100000); // no cash was spent
  assert.equal(r.taxable, 100000 - 3796);
  assert.equal(r.reserve, Math.round((100000 - 3796) * 0.3));
  assert.equal(r.months[11].deductible, 3557);
  const row = r.categories.find((x) => x.line === '9');
  assert.equal(row.name, 'Business mileage (3.3 mi at 72.5¢, 46.8 mi at 76¢)');
  assert.equal(row.deductible, 3796);
  assert.equal(row.spent, 0);
  assert.equal(b.yearReport(2025).mileage.deduction, 700);
  b.saveMileageRate({ start: '2027-01-01', rate: 780 });
  assert.equal(b.rateOn('2028-05-05'), 780);
  b.saveMileageRate({ start: '2027-01-02', rate: 790, old: '2027-01-01' }); // fixing a mistyped start date
  assert.equal(b.rateOn('2027-01-01'), 760);
  b.deleteMileageRate('2027-01-02');
  assert.equal(b.rateOn('2027-06-01'), 760);
  assert.throws(() => b.saveMileageRate({ start: 'soon', rate: 1 }), /Starts on/);
  assert.throws(() => b.deleteClient(c), /trips/);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const out = await (await fetch(`http://127.0.0.1:${server.address().port}/export/mileage-2026.csv`)).text();
  assert.match(out, /2026-12-08,Planning meeting at Acme,Acme,,Home office,Acme HQ,46\.8,Yes,\$0\.760,35\.57,/);
  b.deleteTrip(trip);
  assert.equal(b.yearReport(2026).mileage.trips, 1);
});

test('upgrading mileage rates from one per year to start dates', async (t) => {
  const { openDb } = await import('../src/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-mig-'));
  const v7 = openDb(dir, 7);
  v7.prepare('INSERT INTO mileage_rates VALUES (2027, 780)').run();
  v7.close();
  const { server, books: b } = createApp(dir);
  t.after(() => { server.emit('close'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.deepEqual(b.mileageRates().slice(0, 3).map((r) => [r.start, r.rate]), [['2027-01-01', 780], ['2026-07-01', 760], ['2026-01-01', 725]]);
});

test('upgrading a database from the first version keeps data and backs it up', async (t) => {
  const { openDb } = await import('../src/db.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fb-mig-'));
  const v1 = openDb(dir, 1);
  v1.prepare("INSERT INTO clients (name) VALUES ('Kept')").run();
  v1.close();
  const { server, books: b } = createApp(dir);
  t.after(() => { server.emit('close'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.equal(b.clients()[0].name, 'Kept');
  assert.equal(b.clients()[0].rate, 0);
  b.saveTime(null, { date: '2026-11-03', client_id: 1, bucket: 'Development', hours: 1000, rate: 100 });
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).some((f) => f.startsWith('before-update-v1-')));
});

test('other income counts in reports, by client and by job', async (t) => {
  const { server, books: b } = fresh(t);
  const c = b.saveClient(null, { name: 'Acme' });
  const job = b.saveJob(null, { client_id: c, name: 'Platform' });
  const other = b.saveClient(null, { name: 'Other' });
  const inv = b.saveInvoice(null, draft(c, { tax_rate: 0, past: 'paid', paid_date: '2026-01-15' }));
  b.saveIncome(null, { date: '2026-12-05', client_id: c, job_id: job, description: 'Milestone bonus – Phase 2', amount: 250000, method: 'Bank transfer' });
  b.saveIncome(null, { date: '2026-06-30', client_id: null, description: 'Bank interest', amount: 1234 });
  assert.throws(() => b.saveIncome(null, { date: '2026-12-05', client_id: other, job_id: job, description: 'x', amount: 1 }), /different client/);
  assert.throws(() => b.saveIncome(null, { date: '2026-12-05', description: 'x', amount: 0 }), /Amount/);
  assert.throws(() => b.saveIncome(null, { date: '2026-12-05', description: ' ', amount: 5 }), /Description/);
  const r = b.yearReport(2026);
  assert.equal(r.income, 10001 + 250000 + 1234);
  assert.equal(r.months[11].income, 250000);
  assert.deepEqual(r.clients, [{ client: 'Acme', income: 260001 }, { client: 'No client', income: 1234 }]);
  assert.equal(b.yearReport(2025).income, 0);
  assert.equal(b.jobs()[0].collected, 250000);
  assert.throws(() => b.deleteClient(c), /income/);
  assert.throws(() => b.deleteJob(job), /income/);
  assert.ok(inv);

  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const out = await (await fetch(`http://127.0.0.1:${server.address().port}/export/payments-2026.csv`)).text();
  assert.match(out, /2026-12-05,Other income,,Acme,Milestone bonus – Phase 2,2500\.00,2500\.00,0\.00,Bank transfer,/);
  assert.match(out, /2026-01-15,Invoice payment,INV-1001,Acme,,100\.01,100\.01,0\.00/);
});
