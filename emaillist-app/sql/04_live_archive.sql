-- Past live registrations are moved here once the live is over, so live_registrations only ever holds
-- the upcoming live. Safe to re-run. The follow-up sequence reads both tables, so nobody drops out of it.
create table if not exists live_registrations_archive (
  id              bigint primary key,                 -- the id the row had in live_registrations
  contact_id      bigint references contacts(id) on delete set null,
  first_name      text not null,
  email           text not null,
  whatsapp        text,
  artist_name     text,
  event_name      text not null,
  event_date      date not null,
  registered_at   timestamptz not null,
  unsubscribed_at timestamptz,
  source          text not null,
  archived_at     timestamptz not null default now()
);
create unique index if not exists idx_live_arch_email_date on live_registrations_archive (lower(email), event_date);
create index if not exists idx_live_arch_event_date on live_registrations_archive (event_date);
create index if not exists idx_live_arch_contact on live_registrations_archive (contact_id);

-- The reminder history of the archived rows (what was sent to whom, and when).
create table if not exists live_reminder_log_archive (
  id                  bigint primary key,
  registration_id     bigint not null,                -- id in live_registrations_archive
  kind                text not null,
  status              text not null,
  attempts            int not null,
  provider_message_id text,
  error               text,
  created_at          timestamptz not null,
  updated_at          timestamptz not null,
  sent_at             timestamptz,
  archived_at         timestamptz not null default now()
);
create index if not exists idx_live_rlog_arch_reg on live_reminder_log_archive (registration_id);
