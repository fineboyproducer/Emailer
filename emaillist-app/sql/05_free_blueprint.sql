-- Free Blueprint sign-ups and whether they have bought the lunch that unlocks it.
-- Idempotent: runs on every start (see src/live/migrate.js).
create table if not exists free_blueprint (
  email         text primary key,                      -- stored lower-case
  name          text,
  signed_up_at  timestamptz not null default now(),
  paid_at       timestamptz,                           -- set when the lunch payment is verified; this unlocks the Blueprint
  lunch_kobo    bigint,
  reference     text,                                  -- the Paystack payment reference that unlocked it
  paid_source   text                                   -- 'claim' (the buyer's browser), 'webhook' or 'grandfathered'
);
create unique index if not exists idx_free_blueprint_reference on free_blueprint (reference) where reference is not null;

-- Anyone who already received the Blueprint before lunch became required keeps it.
insert into free_blueprint (email, name, signed_up_at, paid_at, paid_source)
select lower(c.email), c.name, l.sent_at, l.sent_at, 'grandfathered'
  from contacts c
  join contact_segments cs on cs.contact_id = c.id
  join segments s on s.id = cs.segment_id and lower(s.name) = 'free blueprint'
  join sequence_log l on l.email = lower(c.email) and l.step = 'F0' and l.status = 'sent'
on conflict (email) do nothing;
