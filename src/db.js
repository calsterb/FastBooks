import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { localDate } from '../public/money.js';

const SCHEMA = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE clients (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id), name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
  notes TEXT NOT NULL DEFAULT '');
CREATE TABLE categories (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, line TEXT NOT NULL DEFAULT '',
  deductible_pct INTEGER NOT NULL DEFAULT 100 CHECK (deductible_pct BETWEEN 0 AND 100));
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, client_id INTEGER NOT NULL REFERENCES clients(id),
  job_id INTEGER REFERENCES jobs(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','void','writeoff')),
  issue_date TEXT NOT NULL, due_date TEXT NOT NULL, po TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  tax_rate INTEGER NOT NULL DEFAULT 0, subtotal INTEGER NOT NULL, tax INTEGER NOT NULL, total INTEGER NOT NULL CHECK (total >= 0),
  snapshot TEXT);
CREATE TABLE invoice_items (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL, qty INTEGER NOT NULL, unit TEXT NOT NULL DEFAULT '', rate INTEGER NOT NULL,
  taxable INTEGER NOT NULL DEFAULT 0, amount INTEGER NOT NULL);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), method TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '');
CREATE TABLE expenses (
  id INTEGER PRIMARY KEY, date TEXT NOT NULL, vendor TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id),
  amount INTEGER NOT NULL, job_id INTEGER REFERENCES jobs(id), method TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', receipt TEXT, receipt_name TEXT);
CREATE INDEX items_invoice ON invoice_items(invoice_id);
CREATE INDEX payments_invoice ON payments(invoice_id);
CREATE INDEX expenses_date ON expenses(date);
`;

// [name, Schedule C line, deductible %]. Editable in Settings.
const CATEGORIES = [
  ['Advertising', '8', 100], ['Vehicle (gas, repairs, insurance)', '9', 100], ['Commissions & fees', '10', 100],
  ['Contract labor (subcontractors)', '11', 100], ['Tools & equipment', '13', 100], ['Insurance (business)', '15', 100],
  ['Business loan interest', '16b', 100], ['Legal & professional', '17', 100], ['Office expense', '18', 100],
  ['Equipment & vehicle rental', '20a', 100], ['Shop / storage rent', '20b', 100], ['Repairs & maintenance', '21', 100],
  ['Supplies & small tools', '22', 100], ['Licenses, permits & taxes', '23', 100], ['Travel', '24a', 100],
  ['Meals (business)', '24b', 50], ['Utilities & phone', '25', 100], ['Wages', '26', 100],
  ['Job materials', '38', 100], ['Software & subscriptions', '27b', 100], ['Other', '27b', 100],
];

export const DEFAULT_SETTINGS = {
  business_name: '', owner: '', address: '', email: '', phone: '', license: '', logo: '',
  invoice_prefix: 'INV-', next_number: 1001, terms_days: 30, tax_rate: 0, reserve_pct: 30,
  invoice_notes: '', payment_info: '',
};

// Each step upgrades the database by one version. Never edit a step that has shipped; add a new one.
const MIGRATIONS = [
  (db) => {
    db.exec(SCHEMA);
    const ins = db.prepare('INSERT INTO categories (name, line, deductible_pct) VALUES (?,?,?)');
    for (const c of CATEGORIES) ins.run(...c);
  },
  (db) => db.exec(`
    ALTER TABLE clients ADD COLUMN rate INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE time_entries (
      id INTEGER PRIMARY KEY, date TEXT NOT NULL, client_id INTEGER NOT NULL REFERENCES clients(id),
      job_id INTEGER REFERENCES jobs(id), bucket TEXT NOT NULL, hours INTEGER NOT NULL CHECK (hours > 0),
      rate INTEGER NOT NULL, notes TEXT NOT NULL DEFAULT '', invoice_id INTEGER REFERENCES invoices(id));
    CREATE INDEX time_client ON time_entries(client_id, date);
    CREATE INDEX time_invoice ON time_entries(invoice_id);`),
  // Money received without an invoice, e.g. contract milestone bonuses.
  (db) => db.exec(`
    CREATE TABLE other_income (
      id INTEGER PRIMARY KEY, date TEXT NOT NULL, client_id INTEGER REFERENCES clients(id), job_id INTEGER REFERENCES jobs(id),
      description TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0), method TEXT NOT NULL DEFAULT '',
      reference TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '');
    CREATE INDEX income_date ON other_income(date);`),
  // The list of time buckets, starting with the defaults plus any already used.
  (db) => {
    db.exec('CREATE TABLE buckets (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE)');
    const ins = db.prepare('INSERT OR IGNORE INTO buckets (name) VALUES (?)');
    for (const n of ['Development', 'Meetings']) ins.run(n);
    for (const { bucket } of db.prepare('SELECT DISTINCT bucket FROM time_entries ORDER BY bucket').all()) ins.run(bucket);
  },
  // Stored contracts, and a proof document (e.g. a bonus confirmation email) on other income.
  (db) => db.exec(`
    CREATE TABLE contracts (
      id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id), job_id INTEGER REFERENCES jobs(id),
      title TEXT NOT NULL, signed TEXT, start_date TEXT, end_date TEXT, notes TEXT NOT NULL DEFAULT '', file TEXT, file_name TEXT);
    CREATE INDEX contract_client ON contracts(client_id);
    ALTER TABLE other_income ADD COLUMN file TEXT;
    ALTER TABLE other_income ADD COLUMN file_name TEXT;`),
  // A file on an invoice payment, e.g. a photo of the check or the remittance email.
  (db) => db.exec(`
    ALTER TABLE payments ADD COLUMN file TEXT;
    ALTER TABLE payments ADD COLUMN file_name TEXT;`),
  // Mileage log. Miles are tenths of a mile, one way; rates are tenths of a cent per mile.
  (db) => {
    db.exec(`
      CREATE TABLE trips (
        id INTEGER PRIMARY KEY, date TEXT NOT NULL, client_id INTEGER REFERENCES clients(id), job_id INTEGER REFERENCES jobs(id),
        purpose TEXT NOT NULL, start TEXT NOT NULL DEFAULT '', dest TEXT NOT NULL DEFAULT '',
        miles INTEGER NOT NULL CHECK (miles > 0), round_trip INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '');
      CREATE INDEX trip_date ON trips(date);
      CREATE TABLE mileage_rates (year INTEGER PRIMARY KEY, rate INTEGER NOT NULL CHECK (rate >= 0));`);
    // IRS business standard mileage rates
    const ins = db.prepare('INSERT INTO mileage_rates VALUES (?, ?)');
    for (const r of [[2023, 655], [2024, 670], [2025, 700], [2026, 725]]) ins.run(...r);
  },
  // Mileage rates start on a date, because the IRS sometimes changes them mid-year (76c from July 1, 2026).
  (db) => {
    db.exec(`
      CREATE TABLE mileage_rate_starts (start TEXT PRIMARY KEY, rate INTEGER NOT NULL CHECK (rate >= 0));
      INSERT INTO mileage_rate_starts SELECT year || '-01-01', rate FROM mileage_rates;
      DROP TABLE mileage_rates;`);
    db.prepare("INSERT OR IGNORE INTO mileage_rate_starts VALUES ('2026-07-01', 760)").run();
  },
];

// `upTo` exists for tests that need an old-version database.
export function openDb(dir, upTo = MIGRATIONS.length) {
  fs.mkdirSync(path.join(dir, 'receipts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'documents'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'fastbooks.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const { user_version: v } = db.prepare('PRAGMA user_version').get();
  if (v > MIGRATIONS.length) {
    db.close();
    throw new Error('This data file was created by a newer version of FastBooks.');
  }
  if (v > 0 && v < upTo) {
    // Keep a copy from before the upgrade; daily backups get pruned, this one does not.
    const file = path.join(dir, 'backups', `before-update-v${v}-${localDate()}.db`);
    if (!fs.existsSync(file)) db.prepare('VACUUM INTO ?').run(file);
  }
  for (let i = v; i < upTo; i++) {
    tx(db, () => {
      MIGRATIONS[i](db);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// One consistent database copy per day; keeps the newest 30.
export function dailyBackup(db, dir) {
  const folder = path.join(dir, 'backups');
  const file = path.join(folder, `fastbooks-${localDate()}.db`);
  if (!fs.existsSync(file)) {
    const tmp = file + '.tmp';
    fs.rmSync(tmp, { force: true });
    db.prepare('VACUUM INTO ?').run(tmp);
    fs.renameSync(tmp, file);
  }
  const all = fs.readdirSync(folder).filter((f) => /^fastbooks-\d{4}-\d\d-\d\d\.db$/.test(f)).sort();
  for (const f of all.slice(0, -30)) fs.rmSync(path.join(folder, f));
}
