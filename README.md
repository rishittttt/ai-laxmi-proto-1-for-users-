# AI Laxmi – Dukaan App (v4)

Voice se bill, udhar khata, aur asli dukaan ka bill PDF me. Data server ke database me rehta hai.

Same design as your HTML file, but now with:

- Backend: Node + Express (`server.js`)
- Database: **SQLite** (`data/laxmi.db`) – free, no signup, no card
- Brain: Hindi/Hinglish parser on the server (`parser.js`) – free, no AI key
- **Registration page**: dukaan ka naam, GST, plot/shop no., poora address, mobile (OTP ke saath), UPI
- **Bill PDF**: dukaan ka naam, GST, address, mobile, items, discount, GST breakup, total, amount in words
- **Install on phone**: manifest + service worker, home screen icon
- Photo Scan: optional free Google Gemini key, server par rehti hai

## What is free

| Part | Service | Cost |
|---|---|---|
| Server + API | Your computer / Render free | ₹0 |
| Database | SQLite file | ₹0 |
| Voice text | Browser speech (Chrome) | ₹0 |
| Understanding | `parser.js` | ₹0 |
| Bill PDF | `pdfkit` + Noto Devanagari font | ₹0 |
| Photo Scan (optional) | Gemini free tier | ₹0 |
| OTP SMS (optional) | SMS gateway | **paid** (carrier cost) |

## Run it now

```bash
cd ai-laxmi
npm install
cp .env.example .env     # optional, app defaults work
npm start
```

Open <http://localhost:3000>.

Phone se kholna hai (same Wi-Fi):

```bash
HOST=0.0.0.0 PORT=3000 npm start
```

Server apne aap phone wala address print karega (jaise `http://192.168.1.5:3000`).

## Pehli baar: registration page

App kholne par ek hi baar registration page aata hai. Usme maangta hai:

1. Dukaan ka naam, malik ka naam, GST number (na ho to khali)
2. Plot / shop no., pincode, poora address, sheher
3. UPI ID
4. Mobile number (+ optional OTP verify), dusra number, email
5. Bill ke neeche chhota note (terms)

Sab save hone par hi app khulta hai. Settings (⚙️) se dobara badal sakte hain. **Logout** karne par registration page phir khulta hai; purana hisaab database me safe rehta hai.

## OTP ke bare me sach

SMS bhejne ke liye paid gateway chahiye (Sent, Twilio, Fast2SMS). Bina key ke app **computer mode** me chalta hai: OTP screen par hi dikh jaata hai, SMS nahi jaata. Ye kaam karta hai, par ye asli verification nahi hai.

Asli SMS ke liye `.env` me daalein:

```
SENT_API_KEY=...
SENT_PROJECT_ID=...
```

Phir OTP grahak ke phone par SMS se jayega.

## Bill PDF

Har saved bill ke saath:

- Bikri Hisab → **📄** = PDF khulta hai (print / save)
- Bikri Hisab → **➤** = WhatsApp. Phone me PDF attach ho kar share sheet khulti hai; computer par PDF download hoti hai aur WhatsApp ka message khulta hai (file attach karni padti hai)

PDF me: dukaan ka naam, address, mobile (verified), GSTIN, proprietor, bill no., date/time, grahak ka naam + mobile, items (qty, rate, amount), sub total, discount, CGST/SGST breakup, grand total, amount in words, terms, "Thank you".

Kaccha parcha = "PARCHA", bina GST.

Draft bill par discount likh sakte hain (bill ke total ke neeche "Discount (₹)").

## What is in the database

| Table | What it keeps |
|---|---|
| `shop` | naam, GST, address, mobile, UPI, terms, registered flag |
| `customers` | naam, mobile, udhar baaki |
| `items` | saaman ka naam, rate, stock |
| `bills` + `bill_items` | har pakka/kaccha bill, discount ke saath |
| `entries` | udhar wapas (jama) aur kharcha |

Backup: copy `data/laxmi.db` to a safe place.

## API (used by the app)

| Method | Path | Body |
|---|---|---|
| GET | `/api/state` | – |
| POST | `/api/shop/register` | shop fields (name, gst, plot, address, city, pincode, phone, upi, ...) |
| POST | `/api/shop` | edit shop fields |
| POST | `/api/shop/logout` | – |
| POST | `/api/otp/start` | `{phone}` |
| POST | `/api/otp/verify` | `{phone, code}` |
| GET | `/api/bills/:id/pdf` | – (PDF file) |
| POST | `/api/parse` | `{text}` |
| POST | `/api/sales` | `{customer, mode, bill_type, items, discount}` |
| POST | `/api/payments` | `{customer, amount}` |
| POST | `/api/expenses` | `{label, amount}` |
| POST | `/api/customers/phone` | `{name, phone}` |
| POST | `/api/scan` | `{image: base64}` |

## Optional: Photo Scan

1. Open <https://aistudio.google.com> and sign in with Google.
2. Tap **Get API key → Create API key**.
3. Put it in `.env`: `GEMINI_API_KEY=...`
4. Restart the server.

## Install on the phone

1. Phone me wahi address kholein jo computer par khulta hai.
2. Android Chrome: ⋮ → **Install app** / **Add to Home screen**.
3. iPhone Safari: Share (⬆) → **Add to Home Screen**.

Install ke liye page `http` par hona chahiye (localhost ya Wi-Fi address). Hosting par `https` best hai.

## Put it online free: GitHub Pages (browser-only version)

The `docs/` folder is a static copy of the app for GitHub Pages. It needs no server and no computer running.

1. Push the repo to GitHub.
2. Repo **Settings → Pages → Source: Deploy from a branch → main → /docs → Save**.
3. Open `https://<user>.github.io/<repo>/`. It is HTTPS, works on any phone, and can be installed on the home screen.

How this version differs from the server version:

- Data (shop profile, bills, khata, expenses) is saved in one shared **Firebase Realtime Database** (`https://ai-laxmi-default-rtdb.firebaseio.com/laxmi.json`). Every phone sees the same data. You can view it in the Firebase Console: Realtime Database -> Data.
- Old phone data in `localStorage` moves to the database on first load, if the database is still empty.
- The database rules must allow read and write (`".read": true, ".write": true`). Without open rules, the app shows a connection error.
- Profile (⚙️) has **Backup save karein** and **Backup wapas laayein** to move data to another phone or keep a copy. Clearing browser data deletes the hisaab.
- Photo Scan needs your own free Google Gemini key, pasted in the app. The key is saved only on that phone, not on a server. Default model: `gemini-3.5-flash-lite`.
- OTP is demo mode: the code shows on screen, no SMS is sent.
- Bill PDF is made in the browser with the same layout and the Noto Sans Devanagari font.

## Put it online with a server (Render)

1. Push the folder to GitHub (`.env` and `data/` are ignored).
2. On Render: **New → Web Service**, pick the repo, build `npm install`, start `npm start`.
3. Add env vars: `SHOP_NAME`, `SHOP_UPI`, `GEMINI_API_KEY` (optional).
4. **Important:** free Render has no permanent disk, so `data/laxmi.db` resets on deploy. For a permanent free database, move to free Postgres (Supabase or Neon). Tell me and I will switch it.
