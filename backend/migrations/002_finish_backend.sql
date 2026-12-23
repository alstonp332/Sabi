-- Run after schema.sql
alter table products add column reorder_level numeric(12,3) not null default 0;
alter table sales add column voided_at timestamptz,
  add column voided_by uuid references users(id),
  add column void_reason text;
alter table sales add constraint sales_payment_chk check (payment_method in ('cash','mobile','card'));
alter table stock_movements add column note text;
alter table tills add column pairing_hash text,
  add column pairing_expires timestamptz,
  add column paired_at timestamptz,
  add column last_seen timestamptz;
-- Flags are resolved here, because audit_log itself can never be edited
create table flag_resolutions (
  audit_id bigint primary key references audit_log(id),
  supermarket_id uuid not null references supermarkets(id),
  user_id uuid not null references users(id),
  note text,
  created_at timestamptz not null default now()
);
create index on sales (supermarket_id, sold_at);
