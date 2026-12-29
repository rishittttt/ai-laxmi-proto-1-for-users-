import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

const now = () => new Date().toISOString();
export const key = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
const clean = (s, max = 160) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, max);
const name_ = (s) => clean(s, 40);

// Columns added after v3. Old databases get them with "alter table".
const SHOP_EXTRA = {
  gst: 'text',
  plot: 'text',
  address: 'text',
  city: 'text',
  pincode: 'text',
  phone: 'text',
  alt_phone: 'text',
  email: 'text',
  owner: 'text',
  phone_verified: 'integer not null default 0',
  registered: 'integer not null default 0',
  terms: 'text',
};
const BILL_EXTRA = { discount: 'real not null default 0', note: 'text' };

const SHOP_FIELDS = ['name', 'upi', 'gst', 'plot', 'address', 'city', 'pincode', 'phone', 'alt_phone', 'email', 'owner', 'terms'];

export function initDb(file, shopName, shopUpi) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    create table if not exists shop (
      id integer primary key check (id = 1),
      name text not null,
      upi text not null
    );

    create table if not exists customers (
      id integer primary key autoincrement,
      name text not null,
      name_key text not null unique,
      phone text,
      balance real not null default 0,
      created_at text not null
    );

    create table if not exists items (
      id integer primary key autoincrement,
      name text not null,
      name_key text not null unique,
      price real not null default 0,
      stock real not null default 0,
      created_at text not null
    );

    create table if not exists bills (
      id integer primary key autoincrement,
      customer_key text,
      customer_name text not null,
      mode text not null check (mode in ('cash', 'udhar')),
      bill_type text not null check (bill_type in ('pakka', 'kaccha')),
      total real not null,
      created_at text not null
    );

    create table if not exists bill_items (
      id integer primary key autoincrement,
      bill_id integer not null references bills(id) on delete cascade,
      name text not null,
      qty real not null,
      unit text not null,
      rate real not null,
      total real not null
    );
    create index if not exists bill_items_bill on bill_items (bill_id);

    create table if not exists entries (
      id integer primary key autoincrement,
      kind text not null check (kind in ('jama', 'expense')),
      customer_key text,
      customer_name text,
      label text,
      amount real not null,
      created_at text not null
    );
    create index if not exists entries_created on entries (created_at);
  `);
  ensureCols('shop', SHOP_EXTRA);
  ensureCols('bills', BILL_EXTRA);
  db.prepare('insert or ignore into shop (id, name, upi) values (1, ?, ?)').run(shopName, shopUpi);
  return db;
}

function ensureCols(table, cols) {
  const have = db.prepare(`pragma table_info(${table})`).all().map((c) => c.name);
  for (const [col, def] of Object.entries(cols)) {
    if (!have.includes(col)) db.exec(`alter table ${table} add column ${col} ${def}`);
  }
}

function conn() {
  if (!db) throw new Error('Database not ready');
  return db;
}

export function findCustomer(name) {
  return conn().prepare('select * from customers where name_key = ?').get(key(name)) || null;
}

export function ensureCustomer(name) {
  const nameKey = key(name);
  const found = conn().prepare('select * from customers where name_key = ?').get(nameKey);
  if (found) return found;
  const info = conn()
    .prepare('insert into customers (name, name_key, balance, created_at) values (?, ?, 0, ?)')
    .run(name_(name), nameKey, now());
  return conn().prepare('select * from customers where id = ?').get(Number(info.lastInsertRowid));
}

export function setPhone(name, phone) {
  const c = ensureCustomer(name);
  conn().prepare('update customers set phone = ? where id = ?').run(phone, c.id);
  return { ...c, phone };
}

// ---------- shop profile ----------

export function getShop() {
  const row = conn().prepare('select * from shop where id = 1').get() || {};
  const out = { registered: 0, phone_verified: 0 };
  for (const f of SHOP_FIELDS) out[f] = row[f] || '';
  out.registered = Number(row.registered) || 0;
  out.phone_verified = Number(row.phone_verified) || 0;
  return out;
}

const PHONE_RE = /^[6-9]\d{9}$/;
const GST_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

export function saveShop(data, { complete = false } = {}) {
  const cur = getShop();
  const next = { ...cur };
  for (const f of SHOP_FIELDS) {
    if (data[f] !== undefined) next[f] = f === 'name' ? name_(data[f]) : f === 'upi' ? clean(data[f], 60) : clean(data[f]);
  }
  next.gst = next.gst.toUpperCase().replace(/\s+/g, '');
  next.phone = next.phone.replace(/\D/g, '').slice(-10);
  next.alt_phone = next.alt_phone.replace(/\D/g, '').slice(-10);
  next.pincode = next.pincode.replace(/\D/g, '').slice(0, 6);

  const bad = (field, msg) => Object.assign(new Error(msg), { field });
  if (!next.name) throw bad('name', 'Dukaan ka naam khali nahi ho sakta');
  if (next.upi && next.upi !== '' && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(next.upi)) {
    throw bad('upi', 'UPI ID sahi nahi lagi (jaise naam@upi)');
  }
  if (next.gst && !GST_RE.test(next.gst)) throw bad('gst', 'GST number sahi nahi hai (15 characters, jaise 27ABCDE1234F1Z5)');
  if (next.pincode && next.pincode.length !== 6) throw bad('pincode', 'Pincode 6 digit ka hota hai');
  if (next.alt_phone && !PHONE_RE.test(next.alt_phone)) throw bad('alt_phone', 'Dusra number sahi nahi (10 digit)');
  if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) throw bad('email', 'Email sahi nahi lagi');

  if (complete) {
    if (!PHONE_RE.test(next.phone)) throw bad('phone', 'Contact number sahi nahi (10 digit, 6-9 se shuru)');
    if (!next.address) throw bad('address', 'Dukaan ka poora address likhein');
    next.registered = 1;
  }

  conn()
    .prepare(
      `update shop set name=?, upi=?, gst=?, plot=?, address=?, city=?, pincode=?, phone=?, alt_phone=?, email=?, owner=?, terms=?, registered=?, phone_verified=? where id = 1`
    )
    .run(
      next.name,
      next.upi,
      next.gst,
      next.plot,
      next.address,
      next.city,
      next.pincode,
      next.phone,
      next.alt_phone,
      next.email,
      next.owner,
      next.terms,
      next.registered ? 1 : 0,
      next.phone_verified ? 1 : 0
    );
  return getShop();
}

export function setShop({ name, upi }) {
  const s = saveShop({ ...(name != null ? { name } : {}), ...(upi != null ? { upi } : {}) });
  return { name: s.name, upi: s.upi };
}

export function setPhoneVerified(phone) {
  const s = getShop();
  if (s.phone && s.phone === phone) {
    conn().prepare('update shop set phone_verified = 1 where id = 1').run();
  }
  return getShop();
}

// Registration screen shows again after logout. Bills and khata stay safe.
export function logoutShop() {
  conn().prepare('update shop set registered = 0 where id = 1').run();
  return getShop();
}

// ---------- bills ----------

function learnItem(item) {
  const it = conn().prepare('select * from items where name_key = ?').get(key(item.name));
  const rate = Number(item.total) / Number(item.qty);
  if (!it) {
    conn()
      .prepare('insert into items (name, name_key, price, stock, created_at) values (?, ?, ?, ?, ?)')
      .run(name_(item.name), key(item.name), rate, -Number(item.qty), now());
    return;
  }
  conn().prepare('update items set price = ?, stock = ? where id = ?').run(rate, Number(it.stock) - Number(item.qty), it.id);
}

export function addSale({ customer, mode, billType, items, discount, note }) {
  if (!Array.isArray(items) || !items.length) throw new Error('Bill me koi saaman nahi hai');
  const clean_ = [];
  for (const raw of items) {
    const nm = name_(raw.name || '');
    const qty = Number(raw.qty);
    const total = Number(raw.total);
    if (!nm) throw new Error('Saaman ka naam khali hai');
    if (!(qty > 0) || !(total > 0)) throw new Error(`“${nm}” ki quantity ya raqam sahi nahi`);
    clean_.push({ name: nm, qty, unit: String(raw.unit || 'pc').slice(0, 12), total });
  }
  const gross = clean_.reduce((t, i) => t + i.total, 0);
  const disc = Number(discount) || 0;
  if (disc < 0) throw new Error('Discount sahi nahi');
  if (disc >= gross) throw new Error('Discount bill se zyada nahi ho sakta');
  const total = Math.round((gross - disc) * 100) / 100;
  if (mode !== 'cash' && mode !== 'udhar') throw new Error('Bikri cash ya udhar honi chahiye');
  if (mode === 'udhar' && !customer) throw new Error('Udhar ke liye grahak ka naam chahiye');

  conn().exec('begin');
  try {
    const cust = customer ? ensureCustomer(customer) : null;
    const info = conn()
      .prepare(
        'insert into bills (customer_key, customer_name, mode, bill_type, total, created_at, discount, note) values (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        cust ? cust.name_key : null,
        cust ? cust.name : 'Cash grahak',
        mode,
        billType === 'kaccha' ? 'kaccha' : 'pakka',
        total,
        now(),
        disc,
        clean(note, 200)
      );
    const billId = Number(info.lastInsertRowid);
    const line = conn().prepare('insert into bill_items (bill_id, name, qty, unit, rate, total) values (?, ?, ?, ?, ?, ?)');
    for (const it of clean_) {
      line.run(billId, it.name, it.qty, it.unit, it.total / it.qty, it.total);
      learnItem(it);
    }
    if (cust && mode === 'udhar') {
      conn().prepare('update customers set balance = balance + ? where id = ?').run(total, cust.id);
    }
    conn().exec('commit');
    return { id: billId, total, gross, discount: disc, customer: cust ? cust.name : null };
  } catch (e) {
    conn().exec('rollback');
    throw e;
  }
}

export function getBill(id) {
  const bill = conn().prepare('select * from bills where id = ?').get(Number(id));
  if (!bill) return null;
  const items = conn().prepare('select * from bill_items where bill_id = ? order by id asc').all(bill.id);
  const customer = bill.customer_key
    ? conn().prepare('select name, phone, balance from customers where name_key = ?').get(bill.customer_key) || null
    : null;
  return {
    ...bill,
    total: Number(bill.total),
    discount: Number(bill.discount) || 0,
    items: items.map((i) => ({ ...i, qty: Number(i.qty), rate: Number(i.rate), total: Number(i.total) })),
    customer,
    shop: getShop(),
  };
}

export function addPayment({ customer, amount }) {
  const amt = Number(amount);
  if (!customer) throw new Error('Kis grahak ne diye? Naam bataiye');
  if (!(amt > 0)) throw new Error('Raqam sahi nahi lag rahi');
  const c = findCustomer(customer);
  if (!c) throw new Error(`“${name_(customer)}” naam ka khata nahi mila`);
  if (amt > Number(c.balance) + 0.001) {
    throw new Error(`${c.name} ka baaki sirf ₹${Number(c.balance).toLocaleString('en-IN')} hai`);
  }
  conn().exec('begin');
  try {
    conn()
      .prepare('insert into entries (kind, customer_key, customer_name, amount, created_at) values (?, ?, ?, ?, ?)')
      .run('jama', c.name_key, c.name, amt, now());
    conn().prepare('update customers set balance = balance - ? where id = ?').run(amt, c.id);
    conn().exec('commit');
  } catch (e) {
    conn().exec('rollback');
    throw e;
  }
  const bal = Number(c.balance) - amt;
  return {
    name: c.name,
    balance: bal,
    message: `✅ ${c.name} se ₹${amt.toLocaleString('en-IN')} mile. Baaki: ₹${bal.toLocaleString('en-IN')}`,
  };
}

export function addExpense({ label, amount }) {
  const amt = Number(amount);
  if (!(amt > 0)) throw new Error('Kharcha ki raqam sahi nahi');
  conn()
    .prepare('insert into entries (kind, label, amount, created_at) values (?, ?, ?, ?)')
    .run('expense', name_(label || 'Kharcha'), amt, now());
  return { label: name_(label || 'Kharcha'), amount: amt };
}

export function getState() {
  const c = conn();
  const shop = getShop();
  const customers = c.prepare('select name, name_key, phone, balance from customers order by balance desc, name asc').all();
  const items = c.prepare('select name, name_key, price, stock from items order by name asc').all();
  const bills = c.prepare('select * from bills order by id desc limit 300').all();
  const lines = c
    .prepare('select * from bill_items where bill_id in (select id from bills order by id desc limit 300) order by id asc')
    .all();
  const entries = c.prepare('select * from entries order by id desc limit 300').all();

  const linesByBill = new Map();
  for (const l of lines) {
    if (!linesByBill.has(l.bill_id)) linesByBill.set(l.bill_id, []);
    linesByBill.get(l.bill_id).push({ n: l.name, q: l.qty, u: l.unit, total: l.total });
  }

  const custMap = {};
  for (const x of customers) {
    custMap[x.name_key] = { n: x.name, ph: x.phone ? '91' + x.phone : null, b: Number(x.balance) };
  }

  const price = {};
  for (const i of items) if (i.price > 0) price[i.name_key] = Number(i.price);

  const sales = bills.map((b) => ({
    id: b.id,
    t: Date.parse(b.created_at),
    kind: 'sale',
    mode: b.mode,
    c: b.customer_name,
    ck: b.customer_key,
    type: b.bill_type,
    total: Number(b.total),
    discount: Number(b.discount) || 0,
    items: linesByBill.get(b.id) || [],
  }));
  const jama = entries
    .filter((e) => e.kind === 'jama')
    .map((e) => ({ id: 0, t: Date.parse(e.created_at), kind: 'jama', c: e.customer_name, total: Number(e.amount) }));
  const exp = entries
    .filter((e) => e.kind === 'expense')
    .map((e) => ({ t: Date.parse(e.created_at), amt: Number(e.amount), label: e.label }));

  return {
    shop,
    customers: custMap,
    customersList: customers.map((x) => ({ name: x.name, name_key: x.name_key })),
    price,
    sales: [...sales, ...jama].sort((a, b) => b.t - a.t),
    exp,
    nextNo: (bills.length ? Math.max(...bills.map((b) => b.id)) : 0) + 1,
  };
}
