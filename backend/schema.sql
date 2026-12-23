-- Supermarket app: phase 1 schema (Postgres). Money is stored as whole numbers (smallest unit).
create extension if not exists pgcrypto;

create table supermarkets (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  supermarket_id uuid not null references supermarkets(id),
  username text not null,
  name text not null,
  role text not null check (role in ('cashier','manager','admin')),
  password_hash text not null,
  active boolean not null default true,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  unique (supermarket_id, username)
);

create table tills (
  id uuid primary key default gen_random_uuid(),
  supermarket_id uuid not null references supermarkets(id),
  name text not null,
  active boolean not null default true
);

create table products (
  id uuid primary key default gen_random_uuid(),
  supermarket_id uuid not null references supermarkets(id),
  barcode text,
  name text not null,
  price_minor bigint not null check (price_minor >= 0),
  category text,
  sold_by text not null default 'piece' check (sold_by in ('piece','weight')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (supermarket_id, barcode)
);

-- id is created on the till, so a retried sync can never count a sale twice
create table sales (
  id uuid primary key,
  supermarket_id uuid not null references supermarkets(id),
  till_id uuid references tills(id),
  user_id uuid not null references users(id),
  total_minor bigint not null,
  payment_method text not null default 'cash',
  sold_at timestamptz not null,
  synced_at timestamptz not null default now()
);

create table sale_items (
  sale_id uuid not null references sales(id),
  product_id uuid not null references products(id),
  quantity numeric(12,3) not null check (quantity > 0),
  unit_price_minor bigint not null,
  primary key (sale_id, product_id)
);

-- Stock is the SUM of these lines, never one editable number
create table stock_movements (
  id bigserial primary key,
  supermarket_id uuid not null references supermarkets(id),
  product_id uuid not null references products(id),
  quantity_change numeric(12,3) not null,
  reason text not null check (reason in ('sale','delivery','return','adjustment','count')),
  reference_id uuid,
  user_id uuid references users(id),
  till_id uuid references tills(id),
  created_at timestamptz not null default now()
);
create index on stock_movements (supermarket_id, product_id);

create table audit_log (
  id bigserial primary key,
  supermarket_id uuid references supermarkets(id),
  user_id uuid references users(id),
  action text not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- Audit log is append only: nobody can edit or delete lines
create function audit_log_block() returns trigger as $$
begin raise exception 'audit_log is append only'; end $$ language plpgsql;
create trigger audit_log_no_change before update or delete on audit_log
  for each row execute function audit_log_block();
