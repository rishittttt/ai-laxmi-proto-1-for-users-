import 'dotenv/config';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  initDb,
  getState,
  setShop,
  addSale,
  addPayment,
  addExpense,
  setPhone,
  saveShop,
  getShop,
  logoutShop,
  setPhoneVerified,
  getBill,
} from './db.js';
import { buildBillPdf } from './pdf.js';
import { understand } from './parser.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const DB_FILE = process.env.DB_FILE || path.join(root, 'data', 'laxmi.db');

initDb(DB_FILE, process.env.SHOP_NAME || 'Meri Dukaan', process.env.SHOP_UPI || 'yourshop@upi');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16mb' }));
app.use(
  express.static(path.join(root, 'public'), {
    maxAge: '1h',
    setHeaders(res, file) {
      // HTML aur service worker ko browser cache me na rakhein, warna update phone par nahi pahunchta.
      if (/\.(html?|webmanifest)$/.test(file) || file.endsWith('sw.js')) res.setHeader('cache-control', 'no-cache');
    },
  })
);

const fail = (res, code, msg, field) => res.status(code).json(field ? { error: msg, field } : { error: msg });
const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    console.error(e.message || e);
    fail(res, e.status || 400, e.message || 'Kuch gadbad ho gayi', e.field);
  });

const failWith = (msg, status = 400) => Object.assign(new Error(msg), { status });

// ---------- state ----------
app.get(
  '/api/state',
  wrap(async (_req, res) => {
    res.json({ ...getState(), scan: Boolean(process.env.GEMINI_API_KEY) });
  })
);

// ---------- shop ----------
const SHOP_KEYS = ['name', 'upi', 'gst', 'plot', 'address', 'city', 'pincode', 'phone', 'alt_phone', 'email', 'owner', 'terms'];
const pickShop = (body) => {
  const out = {};
  for (const k of SHOP_KEYS) if (body && body[k] !== undefined) out[k] = body[k];
  return out;
};

// Edit shop profile from inside the app.
app.post(
  '/api/shop',
  wrap(async (req, res) => {
    const b = req.body || {};
    if (b.name != null || b.upi != null || !b.registered) {
      if (b.upi != null && b.upi !== '' && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(String(b.upi).trim())) {
        throw failWith('UPI ID sahi nahi lagi (jaise naam@upi)');
      }
    }
    res.json(saveShop(pickShop(b)));
  })
);

// First-time registration (also opened again after logout).
app.post(
  '/api/shop/register',
  wrap(async (req, res) => {
    const b = pickShop(req.body || {});
    const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
    if (phone && verifiedPhones.get(phone) > Date.now()) b.phone_verified = 1;
    res.json(saveShop(b, { complete: true }));
  })
);

app.post(
  '/api/shop/logout',
  wrap(async (_req, res) => {
    const shop = logoutShop();
    res.json({ ok: true, shop });
  })
);

// ---------- OTP for shop contact number ----------
// Codes live in memory for 10 minutes. SMS goes out only if SENT_API_KEY and
// SENT_PROJECT_ID are set. Without them the code is shown on screen (local mode).
const otps = new Map();
const verifiedPhones = new Map();

async function sendSms(phone, code) {
  const key = process.env.SENT_API_KEY;
  const project = process.env.SENT_PROJECT_ID;
  if (!key || !project) return false;
  try {
    const r = await fetch('https://api.sent.dm/v1/messages', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'X-Project-Id': project, 'content-type': 'application/json' },
      body: JSON.stringify({ to: '+91' + phone, body: `${code} is your AI Laxmi verification code. It is valid for 10 minutes.` }),
    });
    if (!r.ok) {
      console.error('SMS failed:', r.status, await r.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error('SMS failed:', e.message);
    return false;
  }
}

app.post(
  '/api/otp/start',
  wrap(async (req, res) => {
    const phone = String((req.body && req.body.phone) || '').replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(phone)) throw failWith('Mobile number sahi nahi (10 digit, 6-9 se shuru)');
    const prev = otps.get(phone);
    if (prev && Date.now() - prev.at < 30 * 1000) throw failWith('Thoda ruk kar dobara bhejein (30 second)');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const sent = await sendSms(phone, code);
    otps.set(phone, { code, exp: Date.now() + 10 * 60 * 1000, tries: 0, at: Date.now() });
    if (sent) return res.json({ ok: true, sent: true });
    console.log(`OTP for +91 ${phone}: ${code}  (SMS gateway not set, so the code is shown in the app)`);
    res.json({ ok: true, sent: false, demoCode: code });
  })
);

app.post(
  '/api/otp/verify',
  wrap(async (req, res) => {
    const phone = String((req.body && req.body.phone) || '').replace(/\D/g, '').slice(-10);
    const code = String((req.body && req.body.code) || '').trim();
    const rec = otps.get(phone);
    if (!rec) throw failWith('Pehle OTP bhejein');
    if (Date.now() > rec.exp) {
      otps.delete(phone);
      throw failWith('OTP ka samay khatam ho gaya. Dobara bhejein');
    }
    if (rec.tries >= 5) {
      otps.delete(phone);
      throw failWith('Bahut baar galat OTP. Naya OTP bhejein');
    }
    rec.tries += 1;
    if (rec.code !== code) throw failWith('OTP galat hai');
    otps.delete(phone);
    verifiedPhones.set(phone, Date.now() + 15 * 60 * 1000);
    const shop = getShop();
    if (shop.phone === phone) setPhoneVerified(phone);
    res.json({ ok: true, phone });
  })
);

// ---------- voice / text understanding ----------
app.post(
  '/api/parse',
  wrap(async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) throw failWith('Kuch boliye ya likhiye');
    const st = getState();
    res.json(understand(text, { customers: st.customersList, prices: st.price }));
  })
);

// ---------- customers ----------
app.post(
  '/api/customers/phone',
  wrap(async (req, res) => {
    const { name, phone } = req.body || {};
    const digits = String(phone || '').replace(/\D/g, '').slice(-10);
    if (!name) throw failWith('Grahak ka naam chahiye');
    if (!/^[6-9]\d{9}$/.test(digits)) throw failWith('Mobile number sahi nahi (10 digit chahiye)');
    const c = setPhone(name, digits);
    res.json({ name: c.name, phone: c.phone });
  })
);

// ---------- sales ----------
app.post(
  '/api/sales',
  wrap(async (req, res) => {
    const { customer, mode, bill_type, items, discount, note } = req.body || {};
    const out = addSale({ customer: customer || null, mode, billType: bill_type, items, discount, note });
    res.json(out);
  })
);

// ---------- bill PDF (print / send on WhatsApp) ----------
app.get(
  '/api/bills/:id/pdf',
  wrap(async (req, res) => {
    const bill = getBill(req.params.id);
    if (!bill) throw failWith('Bill nahi mila', 404);
    const buf = await buildBillPdf(bill);
    const name = `bill-${String(bill.id).padStart(4, '0')}.pdf`;
    res.set({
      'content-type': 'application/pdf',
      'content-disposition': `inline; filename="${name}"`,
      'cache-control': 'no-store',
    });
    res.send(buf);
  })
);

// ---------- payments (udhar wapas) ----------
app.post(
  '/api/payments',
  wrap(async (req, res) => {
    const { customer, amount } = req.body || {};
    res.json(addPayment({ customer, amount }));
  })
);

// ---------- expenses ----------
app.post(
  '/api/expenses',
  wrap(async (req, res) => {
    const { label, amount } = req.body || {};
    res.json(addExpense({ label, amount }));
  })
);

// ---------- photo scan (free Google Gemini key, kept on the server) ----------
const SCAN_PROMPT =
  "This is a photo of a shopkeeper's handwritten or printed bill or item list (Hindi, Hinglish or English). Return ONLY JSON: {\"customer\":string|null,\"items\":[{\"name\":string,\"qty\":number,\"unit\":string,\"total\":number}]}. \"total\" is the line amount in rupees. Write names in Latin script. If quantity or unit is missing use 1 and \"pc\". Do not invent items. If unreadable return {\"customer\":null,\"items\":[]}.";

app.post(
  '/api/scan',
  wrap(async (req, res) => {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw failWith('Photo Scan ke liye server par GEMINI_API_KEY chahiye. .env me daalein aur server restart karein', 503);
    }
    const image = String((req.body && req.body.image) || '');
    if (image.length < 100) throw failWith('Photo nahi mili');
    const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: SCAN_PROMPT }, { inline_data: { mime_type: 'image/jpeg', data: image } }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1500 },
      }),
    });
    if (!r.ok) {
      const body = await r.text();
      console.error('Gemini failed:', body);
      if (r.status === 400 || r.status === 403) throw failWith('Gemini key galat hai ya kaam nahi kar rahi', 502);
      if (r.status === 429) throw failWith('Free limit poori ho gayi, thodi der baad try karein', 429);
      throw failWith('Photo scan error ' + r.status, 502);
    }
    const j = await r.json();
    const txt = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
      .map((p) => p.text || '')
      .join('');
    let data = { customer: null, items: [] };
    try {
      data = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    } catch {
      throw failWith('Photo saaf nahi padhi gayi. Dobara try karein', 502);
    }
    res.json(data);
  })
);

app.get('/api/health', (_req, res) => res.json({ ok: true, db: path.basename(DB_FILE) }));

app.use('/api', (_req, res) => fail(res, 404, 'API route nahi mila'));

app.listen(PORT, HOST, () => {
  console.log(`AI Laxmi chal rahi hai: http://localhost:${PORT}`);
  console.log(`Database: ${DB_FILE}`);
  if (HOST === '0.0.0.0') {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) {
        if (n.family === 'IPv4' && !n.internal) console.log(`Phone se kholein: http://${n.address}:${PORT}`);
      }
    }
  }
});
