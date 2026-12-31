# DigiSevaHub

Cyber-cafe services portal — Cloudflare Worker + D1. Retailer login
(mobile + password), wallet with UPI-QR recharge approved manually by admin,
plans (Free / Pro ₹499 / Premium ₹999 / Business ₹1,999 per month) with
discounted service rates, browser-only print/PDF/photo tools (files never
leave the user's browser), paid card/apply order requests that admin
processes manually, and an API plug-in layer for data services (inactive
until a provider key is supplied — shows "Coming Soon", never charges).

Money is always integer paise. No secrets in code.

## Structure

- `src/index.js` — Worker: pages, JSON API, admin panel
- `src/services.js` — tool/order catalog + plans + prices
- `src/api_services.js` — API-backed services registry + debit→call→refund flow
- `src/auth.js` — PBKDF2 password hashing, HMAC session cookies
- `src/wallet.js` — pricing, debit/credit, plan expiry, UPI link builder
- `schema.sql` — D1 tables (users, wallet_txns, recharge_requests,
  service_orders, service_logs, settings)
- `test/` — `npm test` (node:test)
- `worker-bundle.js` — single-file bundle (esbuild) for dashboard paste-deploy

## Deploy steps (when Abhi says go)

```bash
cd ~/workspace/digisevahub
npm install            # wrangler
npx wrangler login
npm run db:create      # note the database_id it prints
# put that id into wrangler.toml (database_id)
npm run db:schema      # create tables on remote D1
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET   # long random string
npx wrangler secret put UPI_ID           # e.g. yourname@okhdfcbank
npm run deploy
```

Then attach a custom domain in Cloudflare dashboard (Workers → digisevahub →
Settings → Domains & Routes) once the name/domain is chosen.

Alternative without wrangler CLI: create the Worker in the dashboard, paste
`worker-bundle.js` into the editor, create D1 `digisevahub-db`, run
`schema.sql` in its console, bind it as `DB`, and set the secrets above as
encrypted variables.

## Day-to-day admin work

- Open `/admin`, login with ADMIN_PASSWORD.
- **Recharge approve:** user pays on the UPI QR shown on `/wallet`, submits
  amount + UTR. Verify the payment in your UPI app, then Approve — wallet is
  credited instantly. Reject if payment not received.
- **Orders:** card/apply orders appear with customer details. Process
  manually, update status: pending → processing → done (or rejected).
  Note: rejecting an order does not auto-refund; use manual Credit on the
  user row if you want to return the money.
- **Users:** see balances/plans; manual credit/debit with the amount box.

## Turning on API data services later

1. Get provider account + API key + docs.
2. Adjust each service's `provider.path` in `src/api_services.js` to the
   provider's real endpoints (and auth header style in `callProvider` if the
   provider doesn't accept `Authorization: Bearer` + `X-API-Key`).
3. Set secrets: `npx wrangler secret put API_BASE_URL` and
   `npx wrangler secret put API_KEY`, redeploy.
4. Services go live automatically; enable/disable each one from `/admin`
   (API Settings section). Until then they show "Coming Soon" and cannot be
   charged. If a provider call fails or times out, the debit is refunded
   automatically.

## Local test

```bash
npm test
npx wrangler dev       # needs local D1: npm run db:schema:local first
```

