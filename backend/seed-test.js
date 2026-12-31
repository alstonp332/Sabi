// Adds a second shop (no users) with one product at a fixed id, so the smoke test can check
// that the demo shop can never see or change another shop's data. Run once: npm run seed:test
const { makePool } = require('./db');
const OTHER_PRODUCT = '00000000-0000-4000-8000-000000000001';
(async () => {
  const pool = makePool();
  const sm = (await pool.query(
    `insert into supermarkets (code, name) values ('smoke-other','Smoke test other shop')
     on conflict (code) do update set name=excluded.name returning id`)).rows[0].id;
  await pool.query(
    `insert into products (id, supermarket_id, barcode, name, price_minor)
     values ($1,$2,'0000000000001','Other shop item',500) on conflict (id) do nothing`, [OTHER_PRODUCT, sm]);
  console.log('Seeded second shop: smoke-other');
  await pool.end();
})();
