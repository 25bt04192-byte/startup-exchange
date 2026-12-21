-- Run this once in the Supabase SQL Editor for the production project.
create table if not exists public.se_listings (
  id uuid primary key,
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.se_orders (
  order_id text primary key,
  listing_id uuid not null references public.se_listings(id),
  tier text not null,
  amount integer not null,
  currency text not null,
  status text not null default 'created',
  payment_id text,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

create table if not exists public.se_payments (
  payment_id text primary key,
  order_id text not null references public.se_orders(order_id),
  payload jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists se_listings_created_at_idx on public.se_listings (created_at desc);
create index if not exists se_orders_listing_id_idx on public.se_orders (listing_id);
create index if not exists se_payments_created_at_idx on public.se_payments (created_at desc);

alter table public.se_listings enable row level security;
alter table public.se_orders enable row level security;
alter table public.se_payments enable row level security;

revoke all on public.se_listings from anon, authenticated;
revoke all on public.se_orders from anon, authenticated;
revoke all on public.se_payments from anon, authenticated;
