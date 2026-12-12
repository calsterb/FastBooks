import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDb, dailyBackup } from './db.js';
import { makeBooks, UserError } from './books.js';
import { invoiceHtml } from './invoice-html.js';
import { makePdf } from './pdf.js';
import { centsInput, fmtDecimal } from '../public/money.js';

const PUBLIC = path.join(import.meta.dirname, '..', 'public');
const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/money.js': 'money.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg',
  '/manifest.webmanifest': 'manifest.webmanifest', '/icon-180.png': 'icon-180.png', '/icon-192.png': 'icon-192.png', '/icon-512.png': 'icon-512.png' };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const FILE_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const MAX_BODY = 15 * 1024 * 1024;

const sniff = (b) =>
  b.subarray(0, 4).toString('latin1') === '%PDF' ? 'pdf'
  : b.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'jpg'
  : b.subarray(0, 4).toString('hex') === '89504e47' ? 'png'
  : b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' ? 'webp'
  : b.subarray(0, 4).toString('hex') === '504b0304' && b.includes('word/', 0, 'latin1') ? 'docx' : null;

function csv(header, rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+@\t\r]/.test(s) || /^-(?![\d.]+$)/.test(s)) s = "'" + s; // keep spreadsheets from running text as formulas
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  };
  return '﻿' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) over = true; // keep draining so the error response can be delivered
      else chunks.push(c);
    });
    req.on('end', () => (over ? reject(new UserError('That file is too large (15 MB limit).')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

// FASTBOOKS_HOSTS: comma-separated host names (with :port if not the default) that may also reach FastBooks.
const hostList = (s) => String(s ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);

export function createApp(dataDir, { hosts: extraHosts = hostList(process.env.FASTBOOKS_HOSTS) } = {}) {
  const db = openDb(dataDir);
  const books = makeBooks(db);
  const backup = () => { try { dailyBackup(db, dataDir); } catch (e) { console.error('Backup failed:', e.message); } };
  backup();
  const timer = setInterval(backup, 3600_000);
  timer.unref();

  // Files attached to records: expense receipts, contract documents, proof for other income.
  const IMAGES_PDF = ['pdf', 'jpg', 'png', 'webp'];
  const ATTACH = {
    expenses: { get: books.expense, set: books.setReceipt, col: 'receipt', nameCol: 'receipt_name', dir: 'receipts', types: IMAGES_PDF, bad: 'Receipts must be PDF, JPEG, PNG or WebP.' },
    contracts: { get: books.contract, set: books.setContractFile, col: 'file', nameCol: 'file_name', dir: 'documents', types: [...IMAGES_PDF, 'docx'], bad: 'Files must be PDF, Word (.docx), JPEG, PNG or WebP.' },
    payments: { get: books.payment, set: books.setPaymentFile, col: 'file', nameCol: 'file_name', dir: 'documents', types: [...IMAGES_PDF, 'docx'], bad: 'Files must be PDF, Word (.docx), JPEG, PNG or WebP.' },
    income: { get: books.incomeItem, set: books.setIncomeFile, col: 'file', nameCol: 'file_name', dir: 'documents', types: [...IMAGES_PDF, 'docx'], bad: 'Files must be PDF, Word (.docx), JPEG, PNG or WebP.' },
  };
  const filePath = (a, name) => path.join(dataDir, a.dir, path.basename(name));
  const dropFile = (a, row) => { if (row?.[a.col]) fs.rmSync(filePath(a, row[a.col]), { force: true }); };
  const attach = (kind, rowId, raw, req) => {
    const a = ATTACH[kind], row = a.get(rowId);
    const type = sniff(raw);
    if (!a.types.includes(type)) throw new UserError(a.bad);
    const file = `${kind}-${row.id}-${crypto.randomBytes(4).toString('hex')}.${type}`;
    let name;
    try { name = decodeURIComponent(req.headers['x-file-name'] ?? ''); } catch { name = ''; }
    fs.writeFileSync(filePath(a, file), raw);
    a.set(row.id, file, name.slice(0, 200) || file);
    dropFile(a, row);
  };
  const detach = (kind, rowId) => { const a = ATTACH[kind], row = a.get(rowId); a.set(row.id, null, null); dropFile(a, row); };
  const serveFile = (send, kind, rowId) => {
    const a = ATTACH[kind], row = a.get(rowId), file = row[a.col];
    if (!file || !fs.existsSync(filePath(a, file))) return send(404, 'File not found');
    const type = file.split('.').pop();
    const headers = { 'Content-Type': FILE_TYPES[type], 'Content-Security-Policy': '' };
    // Word files download; PDFs and pictures open in the window.
    if (type === 'docx') headers['Content-Disposition'] = `attachment; filename="${(row[a.nameCol] || file).replace(/[^\w .()-]/g, '_')}"`;
    return send(200, fs.readFileSync(filePath(a, file)), headers);
  };

  const exports_ = {
    invoices: (y) => csv(['Number', 'Client', 'Job', 'Status', 'Invoice date', 'Due date', 'Subtotal', 'Sales tax', 'Total', 'Paid', 'Balance'],
      books.invoices().filter((i) => i.issue_date.startsWith(y)).map((i) => [i.number, i.client, i.job, i.state, i.issue_date, i.due_date, ...[i.subtotal, i.tax, i.total, i.paid, i.balance].map(centsInput)])),
    payments: (y) => csv(['Date', 'Type', 'Invoice', 'Client', 'Description', 'Amount', 'Income', 'Sales tax', 'Method', 'Reference'],
      books.moneyIn().filter((r) => r.date.startsWith(y)).sort((a, b) => a.date.localeCompare(b.date))
        .map((r) => [r.date, r.kind, r.number, r.client, r.description, centsInput(r.amount), centsInput(r.income), centsInput(r.tax_part), r.method, r.reference])),
    expenses: (y) => {
      const lines = new Map(books.categories().map((c) => [c.id, c]));
      return csv(['Date', 'Vendor', 'Category', 'Schedule C line', 'Deductible %', 'Amount', 'Job', 'Paid with', 'Notes', 'Receipt file'],
        books.expenses().filter((e) => e.date.startsWith(y)).map((e) => [e.date, e.vendor, e.category, lines.get(e.category_id).line, lines.get(e.category_id).deductible_pct, centsInput(e.amount), e.job, e.method, e.notes, e.receipt]));
    },
    mileage: (y) => csv(['Date', 'Business purpose', 'Client', 'Job', 'From', 'To', 'Miles', 'Round trip', 'Rate per mile', 'Deduction', 'Notes'],
      books.trips().filter((t) => t.date.startsWith(y)).reverse().map((t) => [t.date, t.purpose, t.client, t.job, t.start, t.dest, fmtDecimal(t.total_miles, 1), t.round_trip ? 'Yes' : 'No', '$' + (t.rate / 1000).toFixed(3), centsInput(t.deduction), t.notes])),
    time: (y) => csv(['Date', 'Client', 'Job', 'Bucket', 'Hours', 'Rate', 'Notes', 'Invoice'],
      books.time().filter((t) => t.date.startsWith(y)).reverse().map((t) => [t.date, t.client, t.job, t.bucket, fmtDecimal(t.hours, 3), centsInput(t.rate), t.notes, t.invoice])),
  };

  // [method, pattern, handler(params, body, req)]; a handler's return value is sent as JSON.
  const id = (s) => Number(s);
  const routes = [
    ['GET', /^\/api\/ping$/, () => ({ app: 'fastbooks' })],
    ['GET', /^\/api\/state$/, () => ({
      settings: books.settings(), clients: books.clients(), jobs: books.jobs(), categories: books.categories(), buckets: books.buckets(), contracts: books.contracts(), trips: books.trips(), mileage_rates: books.mileageRates(),
      invoices: books.invoices(), expenses: books.expenses(), time: books.time(), income: books.income(), years: books.years(),
    })],
    ['GET', /^\/api\/report\/(\d{4})$/, ([y]) => ({ ...books.yearReport(y), aging: books.aging() })],
    ['PUT', /^\/api\/settings$/, (_, b) => books.saveSettings(b)],
    ['PUT', /^\/api\/mileage-rates$/, (_, b) => books.saveMileageRate(b)],
    ['DELETE', /^\/api\/mileage-rates\/(\d{4}-\d\d-\d\d)$/, ([d]) => books.deleteMileageRate(d)],
    ['GET', /^\/api\/invoices\/(\d+)$/, ([i]) => books.invoice(id(i))],
    ['POST', /^\/api\/invoices\/(\d+)\/(send|unsend|void|writeoff|reopen)$/, ([i, a]) => books.setStatus(id(i), a)],
    ['POST', /^\/api\/invoices\/(\d+)\/payments$/, ([i], b) => ({ id: books.addPayment(id(i), b) })],
    ['DELETE', /^\/api\/payments\/(\d+)$/, ([i]) => { const old = books.payment(id(i)); books.deletePayment(old.id); dropFile(ATTACH.payments, old); }],
    ['POST', /^\/api\/time\/bill$/, (_, b) => ({ id: books.billTime(b) })],
    ['PUT', /^\/api\/(expenses)\/(\d+)\/receipt$/, ([k, i], raw, req) => attach(k, id(i), raw, req)],
    ['DELETE', /^\/api\/(expenses)\/(\d+)\/receipt$/, ([k, i]) => detach(k, id(i))],
    ['PUT', /^\/api\/(contracts|income|payments)\/(\d+)\/file$/, ([k, i], raw, req) => attach(k, id(i), raw, req)],
    ['DELETE', /^\/api\/(contracts|income|payments)\/(\d+)\/file$/, ([k, i]) => detach(k, id(i))],
  ];
  for (const [p, name] of [['clients', 'Client'], ['jobs', 'Job'], ['time', 'Time'], ['income', 'Income'], ['contracts', 'Contract'], ['trips', 'Trip'], ['categories', 'Category'], ['buckets', 'Bucket'], ['invoices', 'Invoice'], ['expenses', 'Expense']]) {
    routes.push(['POST', new RegExp(`^/api/${p}$`), (_, b) => ({ id: books['save' + name](null, b) })]);
    routes.push(['PUT', new RegExp(`^/api/${p}/(\\d+)$`), ([i], b) => ({ id: books['save' + name](id(i), b) })]);
    routes.push(['DELETE', new RegExp(`^/api/${p}/(\\d+)$`), ([i]) => {
      const a = ATTACH[p], old = a ? a.get(id(i)) : null;
      books['delete' + name](id(i));
      if (a) dropFile(a, old);
    }]);
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, body, headers = {}) => res.writeHead(code, {
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
      ...headers,
    }).end(body);
    const json = (code, v) => send(code, JSON.stringify(v ?? { ok: true }), { 'Content-Type': 'application/json' });
    try {
      // Only FastBooks's own page may talk to the server (blocks other websites and DNS rebinding):
      // this computer by localhost, plus any private addresses named in FASTBOOKS_HOSTS (e.g. a Tailscale name).
      const port = server.address().port;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`, ...extraHosts];
      if (!hosts.includes(req.headers.host)) return json(403, { error: 'Forbidden' });
      if (req.method !== 'GET') {
        let from = null;
        try { from = new URL(req.headers.origin); } catch {}
        const ok = from && ['http:', 'https:'].includes(from.protocol) && hosts.includes(from.host) && !from.pathname.slice(1);
        if (!ok || req.headers['x-fastbooks'] !== '1') return json(403, { error: 'Forbidden' });
      } else if (req.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Forbidden' });

      const url = new URL(req.url, 'http://x');
      let m;
      if (req.method === 'GET') {
        const file = STATIC[url.pathname];
        if (file) return send(200, fs.readFileSync(path.join(PUBLIC, file)), { 'Content-Type': TYPES[path.extname(file)] });
        if ((m = /^\/invoices\/(\d+)\/(print|pdf)$/.exec(url.pathname))) {
          const inv = books.invoice(id(m[1]));
          const html = invoiceHtml(inv);
          if (m[2] === 'print') return send(200, html, { 'Content-Type': TYPES['.html'] });
          const name = `Invoice ${inv.number}`.replace(/[^\w .-]/g, '_');
          const pdf = await makePdf(html);
          return send(200, pdf, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}.pdf"` });
        }
        if ((m = /^\/receipts\/(\d+)$/.exec(url.pathname))) return serveFile(send, 'expenses', id(m[1]));
        if ((m = /^\/documents\/(contracts|income|payments)\/(\d+)$/.exec(url.pathname))) return serveFile(send, m[1], id(m[2]));
        if ((m = /^\/export\/(invoices|payments|expenses|mileage|time)-(\d{4})\.csv$/.exec(url.pathname))) {
          return send(200, exports_[m[1]](m[2]), { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="fastbooks-${m[1]}-${m[2]}.csv"` });
        }
      }
      for (const [method, re, fn] of routes) {
        if (method !== req.method || !(m = re.exec(url.pathname))) continue;
        let body;
        if (method === 'POST' || method === 'PUT') {
          body = await readBody(req);
          if (!/\/(receipt|file)$/.test(url.pathname)) {
            try { body = body.length ? JSON.parse(body) : {}; } catch { throw new UserError('Bad request.'); }
            if (!body || typeof body !== 'object') throw new UserError('Bad request.');
          }
        }
        return json(200, fn(m.slice(1), body, req));
      }
      json(404, { error: 'Not found' });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      if (res.headersSent) res.destroy();
      else json(e instanceof UserError ? 400 : 500, { error: e.message });
    }
  });
  server.on('close', () => { clearInterval(timer); db.close(); });
  return { server, books };
}
