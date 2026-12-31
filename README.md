# Sabi: stock and till app for supermarkets

A till and stock app for supermarkets and shops where the internet comes and goes. Cashiers scan barcodes on a tablet. The app shows the price, takes the payment and deducts stock. It keeps working offline and sends its sales to the cloud when the internet returns. Sabi is a working name: check it is free to use before launch.

## Folders

```
supermarket/
  backend/    Node API and Postgres database (Express, pg, bcrypt)
  frontend/   Tablet and manager app (React, Vite, Dexie, installable as a PWA)
  docs/       The project documents, downloaded as Markdown
```

## Set up on Windows

1. Install Node.js (LTS), Git, and Postgres. Add the Postgres `bin` folder to your PATH.
2. Create the database: `createdb -U postgres supermarket`
3. In `backend`, create the tables, in this order:
   ```
   psql -U postgres -h localhost -d supermarket -f schema.sql
   psql -U postgres -h localhost -d supermarket -f migrations/002_finish_backend.sql
   psql -U postgres -h localhost -d supermarket -f migrations/003_security.sql
   ```
4. Copy `.env.example` to `.env` and fill it in: `DATABASE_URL`, a random `JWT_SECRET` of at least 32 characters. Never commit `.env`. Behind a proxy or load balancer, also set `TRUST_PROXY=1`.
5. Start the backend:
   ```
   npm install
   npm run seed
   node server.js
   ```
   The seed makes a demo shop: shop `demo`, user `admin`. The password is `ADMIN_PASSWORD` from `.env`, or a random one printed once by the seed. `node reset-admin.js` sets a new one the same way.
6. In `frontend`:
   ```
   npm install
   npm run dev
   ```
   Open http://localhost:5173.

## Check that it works

With the backend running, in a second terminal in `backend`:
```
npm run seed:test
ADMIN_PASSWORD=yourpassword npm run smoke
```
`seed:test` adds a second shop so the smoke test can prove one shop never sees another's data. Every line should say PASS.

Check packages for known problems after any change: `npm run audit` in `backend`, `npm audit --omit=dev` in `frontend`.

## Test offline mode

In `frontend`: `npm run build`, then `npm run preview`, and open http://localhost:4173. Sign in while online. In the browser DevTools, Network tab, choose Offline, reload, and make a sale. Switch back to online and the sale syncs within 15 seconds.

## Working rules

- Read the docs before building: implementation.md for the plan, security.md for the rules, decisions.md for why.
- Design and docs first, then build, then test, then commit, then update the docs.
- One commit per finished piece.
- Every database change is a new numbered file in `backend/migrations`.
- Keep `.env` out of git.
