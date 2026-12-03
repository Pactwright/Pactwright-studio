-- How far Studio has read the facilitator's record of exact-refund pacts (ADR-026, ROADMAP S-32). One row.
create table exact_pact_cursor (
  id           boolean primary key default true check (id),
  last_cursor  bigint not null
);
