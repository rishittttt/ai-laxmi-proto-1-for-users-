import 'dotenv/config';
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
} from './db.js';
import { understand } from './parser.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DB_FILE = process.env.DB_FILE || path.join(root, 'data', 'laxmi.db');

initDb(DB_FILE, process.env.SHOP_NAME || 'Meri Dukaan', process.env.SHOP_UPI || 'yourshop@upi');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16mb' }));
app.use(express.static(path.join(root, 'public'), { maxAge: '1h' }));

const fail = (res, code, msg) => res.status(code).json({ error: msg });
const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => {
    console.error(e);
    fail(res, e.status || 400, e.message || 'Kuch gadbad ho gayi');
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
app.post(
  '/api/shop',
  wrap(async (req, res) => {
    const { name, upi } = req.body || {};
    if (upi != null && upi !== '' && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(String(upi).trim())) {
      throw failWith('UPI ID sahi nahi lagi (jaise naam@upi)');
    }
    res.json(setShop({ name, upi }));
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
    const { customer, mode, bill_type, items } = req.body || {};
    const out = addSale({ customer: customer || null, mode, billType: bill_type, items });
    res.json(out);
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
    const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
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

app.listen(PORT, '127.0.0.1', () => {
  console.log(`AI Laxmi chal rahi hai: http://localhost:${PORT}`);
  console.log(`Database: ${DB_FILE}`);
});
