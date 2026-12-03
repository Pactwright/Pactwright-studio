-- Webhooks: signed POSTs for each pact state change of an address (ROADMAP S-31).
-- 009, not 008: 008 is the canary's table (S-30).

create table webhook_subscriptions (
  id                 text primary key,
  address            text not null,
  url                text not null,
  -- HMAC key for the signature. Studio must keep it to sign; it is shown to the subscriber once.
  secret             text not null,
  -- sha256 of the token that reads, and deletes, the subscription. The token itself is never stored.
  manage_token_hash  char(64) not null,
  -- Only events after the subscription was made are sent.
  after_event_id     bigint not null,
  created_at         timestamptz not null default now(),
  disabled_at        timestamptz
);
create index idx_webhook_subscriptions_address on webhook_subscriptions(address) where disabled_at is null;

create table webhook_deliveries (
  id               bigserial primary key,
  subscription_id  text not null references webhook_subscriptions(id) on delete cascade,
  event_id         bigint not null references pact_events(id),
  payload          jsonb not null,
  status           text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  attempts         integer not null default 0,
  next_attempt_at  timestamptz not null default now(),
  last_status      integer,
  last_error       text,
  delivered_at     timestamptz,
  created_at       timestamptz not null default now(),
  unique (subscription_id, event_id)
);
create index idx_webhook_deliveries_due on webhook_deliveries(next_attempt_at) where status = 'pending';
create index idx_webhook_deliveries_subscription on webhook_deliveries(subscription_id, created_at desc);

-- How far the event scan has read. One row.
create table webhook_cursor (
  id             boolean primary key default true check (id),
  last_event_id  bigint not null
);
