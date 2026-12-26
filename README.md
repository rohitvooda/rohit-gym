# Rohit Gym — Visakhapatnam

Cinematic 3D one-page strength gym experience ("The Scroll Is One Lift") with a real-time Owner Console, SQLite database, WhatsApp booking, and Stripe Checkout integration.

## Local Run
```bash
npm install
npm run build
npm start
```
Open:
- **3D website:** `http://localhost:3001`
- **Owner Console:** `http://localhost:3001/admin.html`
- **Payments / Checkout:** `http://localhost:3001/pay.html`

## Environment Variables (`.env` / Vercel)
Copy `.env.example` to `.env` locally (or add these in Vercel → Project Settings → Environment Variables):
- `OWNER_PASSCODE` — strong passcode for `/admin.html`
- `SESSION_SECRET` — long random string (32–64+ chars)
- `WHATSAPP_NUMBER` — WhatsApp number with country code (`917207819299`)
- `STRIPE_SECRET_KEY` — `sk_test_...` or `sk_live_...` (leave blank for local test-ledger mode)
- `STRIPE_PUBLISHABLE_KEY` — `pk_test_...` or `pk_live_...`
- `STRIPE_WEBHOOK_SECRET` — `whsec_...` for `/api/webhooks/stripe` (`checkout.session.completed`)
- `STRIPE_CURRENCY` — `inr`
- `APP_URL` — your live domain (e.g. `https://rohit-gym.vercel.app`)

## Deploying on Vercel
This repo includes `vercel.json` and `api/index.js` (serverless Express handler):
- Static 3D frontend serves from `dist/` with immutable caching on `/assets/*`.
- `/api/*` routes to `api/index.js`, and `/admin` & `/pay` map cleanly to `admin.html` and `pay.html`.
- The Owner Console automatically switches from SSE to 4-second live polling if serverless SSE closes.
- **Database note for Vercel:** Vercel's filesystem is ephemeral (`/tmp/rohit-gym.db`), so data resets on cold starts unless you connect a persistent cloud database (e.g., Supabase Postgres, Neon, or Turso) or host the Node server on Railway/Render with a persistent disk for `data/harsha-gym.db`.
