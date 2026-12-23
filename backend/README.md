# Supermarket API (phase 1)

1. Install Node 18+ and Postgres.
2. `createdb supermarket && psql supermarket -f schema.sql`
3. `cp .env.example .env`, then set DATABASE_URL and a long random JWT_SECRET.
4. `npm install && npm run seed && npm start`

Try it:
- POST /auth/login  {"shop":"demo","username":"admin","password":"Pwmnb123!"}
- GET /products  (Authorization: Bearer <token>)
- POST /sales/sync  {"sales":[{"id":"<uuid made on the till>","items":[{"product_id":"<id>","qty":1,"unit_price":20000}]}]}
  Sending the same sale id twice is safe: the second one comes back under "duplicates".

Money is in whole numbers (smallest unit). Stock is the sum of stock_movements.

## Setup order (new database)
1. `psql supermarket -f schema.sql`
2. `psql supermarket -f migrations/002_finish_backend.sql`
3. `npm install && npm run seed && npm start`

## Endpoints added in the second pass
- Users (admin): GET /users, PATCH /users/:id (role, disable, reset password)
- Tills (admin): GET /tills, POST /tills, PATCH /tills/:id (rename, block), POST /tills/:id/pairing-code
- Tablet pairing (no login): POST /tills/pair {shop, code} returns till_id
- Products: PATCH /products/:id (name, barcode, category, reorder_level, deactivate)
- Voids (manager): POST /sales/:id/void {reason}, GET /sales/voids
- Stock (manager): POST /stock/adjust, POST /stock/count, GET /stock/low
- Flags (manager): POST /flags/:id/resolve
- Reports (manager): GET /reports/sales, /reports/cashiers, /reports/top-items (?from=YYYY-MM-DD&to=YYYY-MM-DD)
- Audit (admin): GET /audit

Notes: a disabled user stops working on their next request. A sale from a blocked till is rejected
at sync and listed under "rejected" for the manager to review.
