# Supermarket API (phase 1)

1. Install Node 18+ and Postgres.
2. `createdb supermarket`, then run `schema.sql` and each file in `migrations/` in number order
3. `cp .env.example .env`, then set DATABASE_URL and a long random JWT_SECRET.
4. `npm install && npm run seed && npm start`

Try it:
- POST /auth/login  {"shop":"demo","username":"admin","password":"<printed by the seed>"}
- GET /products  (Authorization: Bearer <token>)
- POST /sales/sync  {"sales":[{"id":"<uuid made on the till>","items":[{"product_id":"<id>","qty":1,"unit_price":20000}]}]}
  Sending the same sale id twice is safe: the second one comes back under "duplicates".

Money is in whole numbers (smallest unit). Stock is the sum of stock_movements.

## Setup order (new database)
1. `psql supermarket -f schema.sql`
2. `psql supermarket -f migrations/002_finish_backend.sql`
3. `psql supermarket -f migrations/003_security.sql`
4. `npm install && npm run seed && npm start`

## Endpoints added in the second pass
- Users (admin): GET /users, PATCH /users/:id (role, disable, reset password)
- Tills (admin): GET /tills, POST /tills, PATCH /tills/:id (rename, block), POST /tills/:id/pairing-code
- Tablet pairing (no login): POST /tills/pair {shop, code} returns till_id and till_key.
  A sale that names a till_id must send that key in the X-Till-Key header.
- Products: PATCH /products/:id (name, barcode, category, reorder_level, deactivate)
- Voids (manager): POST /sales/:id/void {reason}, GET /sales/voids
- Stock (manager): POST /stock/adjust, POST /stock/count, GET /stock/low
- Flags (manager): POST /flags/:id/resolve
- Reports (manager): GET /reports/sales, /reports/cashiers, /reports/top-items (?from=YYYY-MM-DD&to=YYYY-MM-DD)
- Audit (admin): GET /audit

Notes: a disabled user stops working on their next request. A password reset or role change also signs the user out.
Sale totals always use the server's prices; a different till price is flagged under /flags as price_mismatch.
Sales dated more than 30 days ago or in the future are rejected with reason bad_date. A sale from a blocked till is rejected
at sync and listed under "rejected" for the manager to review.
