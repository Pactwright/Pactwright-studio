-- One row per live canary pact (Kit ROADMAP K-27): what it bought, and how far it got. ROADMAP S-30.

create table ops_canary_runs (
  id            bigserial primary key,
  ok            boolean not null,
  failed_at     text,
  error         text,
  pact_id       text,
  payment_tx    text,
  verdict       text,
  envelope_ref  text,
  swept         boolean,
  duration_ms   integer not null,
  started_at    timestamptz not null,
  recorded_at   timestamptz not null default now()
);

create index idx_ops_canary_runs_recorded on ops_canary_runs(recorded_at desc);
