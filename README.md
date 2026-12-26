# AI Laxmi – Dukaan App (v3)

Voice se bill, udhar khata aur bikri ka hisaab. Ab data phone me nahi, **server ke database** me rehta hai.

Same design as your HTML file, but now:

- Backend: Node + Express (`server.js`)
- Database: **SQLite** (`data/laxmi.db`) – free, no signup, no card
- Brain: Hindi/Hinglish parser on the server (`parser.js`) – free, no AI key
- Photo Scan: optional free Google Gemini key, kept on the server, not in the phone
- Phone app: manifest + icons + service worker, so it installs on the home screen

## What is free

| Part | Service | Cost |
|---|---|---|
| Server + API | Your computer / Render free | ₹0 |
| Database | SQLite file | ₹0 |
| Voice text | Browser speech (Chrome) | ₹0 |
| Understanding | `parser.js` | ₹0 |
| Photo Scan (optional) | Gemini free tier | ₹0 |

## Run it now

```bash
cd ai-laxmi
npm install
cp .env.example .env     # optional, app defaults work
npm start
```

Open <http://localhost:3000>. On your phone: open `http://YOUR-PC-IP:3000` in Chrome.

## First 3 steps in the app

1. Tap the shop name (✎) and set your dukaan name.
2. Tap UPI ✎ and set your UPI ID.
3. Tap the mic and say: “Ramesh Kumar ko 450 ka cotton handloom jodo”.

Each saved bill goes into the database. A draft bill stays on the phone until you save it.

## What is in the database

| Table | What it keeps |
|---|---|
| `shop` | dukaan ka naam, UPI |
| `customers` | naam, mobile, udhar baaki |
| `items` | saaman ka naam, rate, stock |
| `bills` + `bill_items` | har pakka/kaccha bill |
| `entries` | udhar wapas (jama) aur kharcha |

Backup: copy `data/laxmi.db` to a safe place.

## API (used by the app)

| Method | Path | Body |
|---|---|---|
| GET | `/api/state` | – |
| POST | `/api/parse` | `{text}` |
| POST | `/api/sales` | `{customer, mode, bill_type, items:[{name,qty,unit,total}]}` |
| POST | `/api/payments` | `{customer, amount}` |
| POST | `/api/expenses` | `{label, amount}` |
| POST | `/api/customers/phone` | `{name, phone}` |
| POST | `/api/shop` | `{name, upi}` |
| POST | `/api/scan` | `{image: base64}` |

## Optional: Photo Scan

1. Open <https://aistudio.google.com> and sign in with Google.
2. Tap **Get API key → Create API key**.
3. Put it in `.env`: `GEMINI_API_KEY=...`
4. Restart the server. Photo Scan is now on.

Free tier has daily limits. Photo goes to Google. Do not scan personal documents.

## Put it online (free)

1. Push the folder to GitHub (`.env` is ignored, `data/` is ignored).
2. On Render: **New → Web Service**, pick the repo, build `npm install`, start `npm start`.
3. Add env vars: `SHOP_NAME`, `SHOP_UPI`, `GEMINI_API_KEY` (optional).
4. **Important:** free Render has no permanent disk. To keep data, either use a Render disk (paid) or open **Shell/Terminal** and note that the SQLite file resets on deploy.

For a permanent free database, the next step is a free Postgres account (Supabase or Neon). The tables in `db.js` map to it one-to-one. Tell me and I will switch the app to it.
