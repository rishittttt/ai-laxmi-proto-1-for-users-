// Browser-only backend for the GitHub Pages build.
// All data is saved in this browser (localStorage) instead of the SQLite server.
(function () {
  const DB_KEY = 'laxmi-db-v1';
  const KEY_KEY = 'laxmi-gemini-key';
  const MODEL = 'gemini-3.5-flash-lite';

  const now = () => new Date().toISOString();
  const key = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
  const clean = (s, max = 160) => String(s == null ? '' : s).trim().replace(/\s+/g, ' ').slice(0, max);
  const name_ = (s) => clean(s, 40);
  const bad = (field, msg) => Object.assign(new Error(msg), { field });

  const SHOP_FIELDS = ['name', 'upi', 'gst', 'plot', 'address', 'city', 'pincode', 'phone', 'alt_phone', 'email', 'owner', 'terms'];

  let db = null;

  function emptyDb() {
    return {
      shop: {
        name: 'Meri Dukaan', upi: 'yourshop@upi', gst: '', plot: '', address: '', city: '', pincode: '',
        phone: '', alt_phone: '', email: '', owner: '', terms: '', registered: 0, phone_verified: 0,
      },
      customers: [], // {id, name, name_key, phone, balance, created_at}
      items: [], // {id, name, name_key, price, stock, created_at}
      bills: [], // {id, customer_key, customer_name, mode, bill_type, total, discount, note, created_at, items:[{name,qty,unit,rate,total}]}
      entries: [], // {id, kind, customer_key, customer_name, label, amount, created_at}
    };
  }

  function load() {
    if (db) return db;
    try {
      const raw = localStorage.getItem(DB_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        db = { ...emptyDb(), ...d };
        db.shop = { ...emptyDb().shop, ...(d.shop || {}) };
        for (const k of ['customers', 'items', 'bills', 'entries']) if (!Array.isArray(db[k])) db[k] = [];
      } else db = emptyDb();
    } catch (e) {
      db = emptyDb();
    }
    return db;
  }

  function save() {
    try {
      localStorage.setItem(DB_KEY, JSON.stringify(db));
    } catch (e) {
      throw new Error('Phone me data save nahi ho paya (browser storage full ho sakta hai)');
    }
  }

  const nextId = (arr) => (arr.length ? Math.max(...arr.map((x) => Number(x.id) || 0)) + 1 : 1);

  // ---------- shop profile ----------

  function getShop() {
    const s = load().shop;
    const out = { registered: 0, phone_verified: 0 };
    for (const f of SHOP_FIELDS) out[f] = s[f] || '';
    out.registered = Number(s.registered) || 0;
    out.phone_verified = Number(s.phone_verified) || 0;
    return out;
  }

  const PHONE_RE = /^[6-9]\d{9}$/;
  const GST_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/;

  function saveShop(data, { complete = false } = {}) {
    const cur = getShop();
    const next = { ...cur };
    for (const f of SHOP_FIELDS) {
      if (data[f] !== undefined) next[f] = f === 'name' ? name_(data[f]) : f === 'upi' ? clean(data[f], 60) : clean(data[f]);
    }
    next.gst = next.gst.toUpperCase().replace(/\s+/g, '');
    next.phone = next.phone.replace(/\D/g, '').slice(-10);
    next.alt_phone = next.alt_phone.replace(/\D/g, '').slice(-10);
    next.pincode = next.pincode.replace(/\D/g, '').slice(0, 6);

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
    load().shop = next;
    save();
    return getShop();
  }

  function logoutShop() {
    load().shop.registered = 0;
    save();
    return getShop();
  }

  // ---------- customers ----------

  function findCustomer(name) {
    const k = key(name);
    return load().customers.find((c) => c.name_key === k) || null;
  }

  function ensureCustomer(name) {
    const found = findCustomer(name);
    if (found) return found;
    const c = { id: nextId(load().customers), name: name_(name), name_key: key(name), phone: null, balance: 0, created_at: now() };
    load().customers.push(c);
    return c;
  }

  function setPhone(name, phone) {
    const c = ensureCustomer(name);
    c.phone = phone;
    save();
    return { ...c };
  }

  // ---------- bills ----------

  function learnItem(it) {
    const d = load();
    const item = d.items.find((x) => x.name_key === key(it.name));
    const rate = Number(it.total) / Number(it.qty);
    if (!item) {
      d.items.push({ id: nextId(d.items), name: name_(it.name), name_key: key(it.name), price: rate, stock: -Number(it.qty), created_at: now() });
    } else {
      item.price = rate;
      item.stock = Number(item.stock) - Number(it.qty);
    }
  }

  function addSale({ customer, mode, billType, items, discount, note }) {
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

    const d = load();
    const cust = customer ? ensureCustomer(customer) : null;
    const billId = nextId(d.bills);
    d.bills.push({
      id: billId,
      customer_key: cust ? cust.name_key : null,
      customer_name: cust ? cust.name : 'Cash grahak',
      mode,
      bill_type: billType === 'kaccha' ? 'kaccha' : 'pakka',
      total,
      created_at: now(),
      discount: disc,
      note: clean(note, 200),
      items: clean_.map((it) => ({ name: it.name, qty: it.qty, unit: it.unit, rate: it.total / it.qty, total: it.total })),
    });
    for (const it of clean_) learnItem(it);
    if (cust && mode === 'udhar') cust.balance = Number(cust.balance) + total;
    save();
    return { id: billId, total, gross, discount: disc, customer: cust ? cust.name : null };
  }

  function getBill(id) {
    const d = load();
    const bill = d.bills.find((b) => Number(b.id) === Number(id));
    if (!bill) return null;
    const customer = bill.customer_key
      ? (() => {
          const c = d.customers.find((x) => x.name_key === bill.customer_key);
          return c ? { name: c.name, phone: c.phone, balance: Number(c.balance) } : null;
        })()
      : null;
    return {
      ...bill,
      total: Number(bill.total),
      discount: Number(bill.discount) || 0,
      items: (bill.items || []).map((i) => ({ ...i, qty: Number(i.qty), rate: Number(i.rate), total: Number(i.total) })),
      customer,
      shop: getShop(),
    };
  }

  // ---------- payments and expenses ----------

  function addPayment({ customer, amount }) {
    const amt = Number(amount);
    if (!customer) throw new Error('Kis grahak ne diye? Naam bataiye');
    if (!(amt > 0)) throw new Error('Raqam sahi nahi lag rahi');
    const c = findCustomer(customer);
    if (!c) throw new Error(`“${name_(customer)}” naam ka khata nahi mila`);
    if (amt > Number(c.balance) + 0.001) {
      throw new Error(`${c.name} ka baaki sirf ₹${Number(c.balance).toLocaleString('en-IN')} hai`);
    }
    const d = load();
    d.entries.push({ id: nextId(d.entries), kind: 'jama', customer_key: c.name_key, customer_name: c.name, label: null, amount: amt, created_at: now() });
    c.balance = Number(c.balance) - amt;
    save();
    const bal = c.balance;
    return {
      name: c.name,
      balance: bal,
      message: `✅ ${c.name} se ₹${amt.toLocaleString('en-IN')} mile. Baaki: ₹${bal.toLocaleString('en-IN')}`,
    };
  }

  function addExpense({ label, amount }) {
    const amt = Number(amount);
    if (!(amt > 0)) throw new Error('Kharcha ki raqam sahi nahi');
    const d = load();
    const lb = name_(label || 'Kharcha');
    d.entries.push({ id: nextId(d.entries), kind: 'expense', customer_key: null, customer_name: null, label: lb, amount: amt, created_at: now() });
    save();
    return { label: lb, amount: amt };
  }

  // ---------- full state for the app ----------

  function getState() {
    const d = load();
    const shop = getShop();
    const customers = [...d.customers].sort((a, b) => Number(b.balance) - Number(a.balance) || String(a.name).localeCompare(String(b.name)));
    const price = {};
    for (const i of d.items) if (i.price > 0) price[i.name_key] = Number(i.price);

    const bills = [...d.bills].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 300);
    const entries = [...d.entries].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 300);

    const custMap = {};
    for (const x of customers) {
      custMap[x.name_key] = { n: x.name, ph: x.phone ? '91' + x.phone : null, b: Number(x.balance) };
    }

    const sales = bills.map((b) => ({
      id: Number(b.id),
      t: Date.parse(b.created_at),
      kind: 'sale',
      mode: b.mode,
      c: b.customer_name,
      ck: b.customer_key,
      type: b.bill_type,
      total: Number(b.total),
      discount: Number(b.discount) || 0,
      items: (b.items || []).map((l) => ({ n: l.name, q: Number(l.qty), u: l.unit, total: Number(l.total) })),
    }));
    const jama = entries
      .filter((e) => e.kind === 'jama')
      .map((e) => ({ id: 0, t: Date.parse(e.created_at), kind: 'jama', c: e.customer_name, total: Number(e.amount) }));
    const exp = entries
      .filter((e) => e.kind === 'expense')
      .map((e) => ({ id: Number(e.id), t: Date.parse(e.created_at), amt: Number(e.amount), label: e.label }));

    return {
      shop,
      customers: custMap,
      customersList: customers.map((x) => ({ name: x.name, name_key: x.name_key })),
      price,
      sales: [...sales, ...jama].sort((a, b) => b.t - a.t),
      exp,
      nextNo: (d.bills.length ? Math.max(...d.bills.map((b) => Number(b.id) || 0)) : 0) + 1,
    };
  }

  // ---------- OTP (demo mode, shown on screen; no SMS from a static site) ----------

  const otps = new Map();
  const verifiedPhones = new Map();

  function otpStart(phoneRaw) {
    const phone = String(phoneRaw || '').replace(/\D/g, '').slice(-10);
    if (!PHONE_RE.test(phone)) throw new Error('Mobile number sahi nahi (10 digit, 6-9 se shuru)');
    const prev = otps.get(phone);
    if (prev && Date.now() - prev.at < 30 * 1000) throw new Error('Thoda ruk kar dobara bhejein (30 second)');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    otps.set(phone, { code, exp: Date.now() + 10 * 60 * 1000, tries: 0, at: Date.now() });
    return { ok: true, sent: false, demoCode: code };
  }

  function otpVerify(phoneRaw, codeRaw) {
    const phone = String(phoneRaw || '').replace(/\D/g, '').slice(-10);
    const code = String(codeRaw || '').trim();
    const rec = otps.get(phone);
    if (!rec) throw new Error('Pehle OTP bhejein');
    if (Date.now() > rec.exp) {
      otps.delete(phone);
      throw new Error('OTP ka samay khatam ho gaya. Dobara bhejein');
    }
    if (rec.tries >= 5) {
      otps.delete(phone);
      throw new Error('Bahut baar galat OTP. Naya OTP bhejein');
    }
    rec.tries += 1;
    if (rec.code !== code) throw new Error('OTP galat hai');
    otps.delete(phone);
    verifiedPhones.set(phone, Date.now() + 15 * 60 * 1000);
    const shop = getShop();
    if (shop.phone === phone) {
      load().shop.phone_verified = 1;
      save();
    }
    return { ok: true, phone };
  }

  // ---------- Photo Scan (Gemini key saved on this phone only) ----------

  const getKey = () => (localStorage.getItem(KEY_KEY) || '').trim();

  const SCAN_PROMPT =
    "This is a photo of a shopkeeper's handwritten or printed bill or item list (Hindi, Hinglish or English). Return ONLY JSON: {\"customer\":string|null,\"items\":[{\"name\":string,\"qty\":number,\"unit\":string,\"total\":number}]}. \"total\" is the line amount in rupees. Write names in Latin script. If quantity or unit is missing use 1 and \"pc\". Do not invent items. If unreadable return {\"customer\":null,\"items\":[]}.";

  async function scanImage(image) {
    const k = getKey();
    if (!k) throw new Error('Photo Scan ke liye pehle free Gemini key daalein');
    if (!image || String(image).length < 100) throw new Error('Photo nahi mili');
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': k, 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: SCAN_PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1500 },
      }),
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 403) throw new Error('Gemini key galat hai ya kaam nahi kar rahi');
      if (r.status === 429) throw new Error('Free limit poori ho gayi, thodi der baad try karein');
      throw new Error('Photo scan error ' + r.status);
    }
    const j = await r.json();
    const txt = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
      .map((p) => p.text || '')
      .join('');
    try {
      return JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    } catch (e) {
      throw new Error('Photo saaf nahi padhi gayi. Dobara try karein');
    }
  }

  // ---------- backup and restore ----------

  function exportBackup() {
    load();
    return JSON.stringify(db, null, 2);
  }

  function importBackup(text) {
    let d;
    try {
      d = JSON.parse(text);
    } catch (e) {
      throw new Error('Backup file sahi nahi hai');
    }
    if (!d || typeof d !== 'object' || !d.shop || !Array.isArray(d.bills) || !Array.isArray(d.customers)) {
      throw new Error('Ye AI Laxmi ka backup file nahi hai');
    }
    db = { ...emptyDb(), ...d };
    db.shop = { ...emptyDb().shop, ...(d.shop || {}) };
    for (const k of ['customers', 'items', 'bills', 'entries']) if (!Array.isArray(db[k])) db[k] = [];
    save();
    return true;
  }

  // ---------- API used by index.html ----------

  async function api(path, body) {
    body = body || {};
    switch (path) {
      case 'state':
        return { ...getState(), scan: Boolean(getKey()) };
      case 'shop': {
        const b = body;
        if (b.upi != null && b.upi !== '' && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(String(b.upi).trim())) {
          throw new Error('UPI ID sahi nahi lagi (jaise naam@upi)');
        }
        const pick = {};
        for (const k of SHOP_FIELDS) if (b[k] !== undefined) pick[k] = b[k];
        return saveShop(pick);
      }
      case 'shop/register': {
        const pick = {};
        for (const k of SHOP_FIELDS) if (body[k] !== undefined) pick[k] = body[k];
        const phone = String(pick.phone || '').replace(/\D/g, '').slice(-10);
        if (phone && verifiedPhones.get(phone) > Date.now()) load().shop.phone_verified = 1;
        return saveShop(pick, { complete: true });
      }
      case 'shop/logout':
        return { ok: true, shop: logoutShop() };
      case 'otp/start':
        return otpStart(body.phone);
      case 'otp/verify':
        return otpVerify(body.phone, body.code);
      case 'parse': {
        const text = String(body.text || '').trim();
        if (!text) throw new Error('Kuch boliye ya likhiye');
        const st = getState();
        return window.LaxmiParser.understand(text, { customers: st.customersList, prices: st.price });
      }
      case 'customers/phone': {
        const { name, phone } = body;
        const digits = String(phone || '').replace(/\D/g, '').slice(-10);
        if (!name) throw new Error('Grahak ka naam chahiye');
        if (!PHONE_RE.test(digits)) throw new Error('Mobile number sahi nahi (10 digit chahiye)');
        const c = setPhone(name, digits);
        return { name: c.name, phone: c.phone };
      }
      case 'sales':
        return addSale({
          customer: body.customer || null,
          mode: body.mode,
          billType: body.bill_type,
          items: body.items,
          discount: body.discount,
          note: body.note,
        });
      case 'payments':
        return addPayment({ customer: body.customer, amount: body.amount });
      case 'expenses':
        return addExpense({ label: body.label, amount: body.amount });
      case 'scan':
        return scanImage(body.image);
      case 'bill':
        return getBill(body.id);
      default:
        throw new Error('API route nahi mila');
    }
  }

  window.__laxmiApi = api;
  window.LaxmiBackend = { getBill, exportBackup, importBackup, getKey, KEY_KEY };
})();
