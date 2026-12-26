import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let db = null;

const now = () => new Date().toISOString();
export const key = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
const name_ = (s) => String(s).trim().replace(/\s+/g, ' ').slice(0, 40);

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
  db.prepare('insert or ignore into shop (id, name, upi) values (1, ?, ?)').run(shopName, shopUpi);
  return db;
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

export function setShop({ name, upi }) {
  const row = conn().prepare('select * from shop where id = 1').get();
  const n = name != null ? name_(name) : row.name;
  const u = upi != null ? String(upi).trim().slice(0, 60) : row.upi;
  if (!n) throw new Error('Dukaan ka naam khali nahi ho sakta');
  conn().prepare('update shop set name = ?, upi = ? where id = 1').run(n, u);
  return { name: n, upi: u };
}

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

export function addSale({ customer, mode, billType, items }) {
  if (!Array.isArray(items) || !items.length) throw new Error('Bill me koi saaman nahi hai');
  const clean = [];
  for (const raw of items) {
    const name = name_(raw.name || '');
    const qty = Number(raw.qty);
    const total = Number(raw.total);
    if (!name) throw new Error('Saaman ka naam khali hai');
    if (!(qty > 0) || !(total > 0)) throw new Error(`“${name}” ki quantity ya raqam sahi nahi`);
    clean.push({ name, qty, unit: String(raw.unit || 'pc').slice(0, 12), total });
  }
  const total = clean.reduce((t, i) => t + i.total, 0);
  if (mode !== 'cash' && mode !== 'udhar') throw new Error('Bikri cash ya udhar honi chahiye');
  if (mode === 'udhar' && !customer) throw new Error('Udhar ke liye grahak ka naam chahiye');

  conn().exec('begin');
  try {
    const cust = customer ? ensureCustomer(customer) : null;
    const info = conn()
      .prepare('insert into bills (customer_key, customer_name, mode, bill_type, total, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(cust ? cust.name_key : null, cust ? cust.name : 'Cash grahak', mode, billType === 'kaccha' ? 'kaccha' : 'pakka', total, now());
    const billId = Number(info.lastInsertRowid);
    const line = conn().prepare('insert into bill_items (bill_id, name, qty, unit, rate, total) values (?, ?, ?, ?, ?, ?)');
    for (const it of clean) {
      line.run(billId, it.name, it.qty, it.unit, it.total / it.qty, it.total);
      learnItem(it);
    }
    if (cust && mode === 'udhar') {
      conn().prepare('update customers set balance = balance + ? where id = ?').run(total, cust.id);
    }
    conn().exec('commit');
    return { id: billId, total, customer: cust ? cust.name : null };
  } catch (e) {
    conn().exec('rollback');
    throw e;
  }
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
  const shop = c.prepare('select name, upi from shop where id = 1').get();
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
    type: b.bill_type,
    total: Number(b.total),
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
