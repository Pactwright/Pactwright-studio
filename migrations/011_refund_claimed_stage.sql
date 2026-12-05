-- `refund_claimed` (contracts ADR-028): a refund that `settle` / `close_meter` could not push to the buyer
-- and held, paid out later by `claim_refund`. Not a terminal transition: the settle already counted it in
-- `to_buyer`, so the indexer records the event and changes no amounts.
alter table pact_events drop constraint pact_events_stage_check;
alter table pact_events add constraint pact_events_stage_check
  check (stage in ('opened','paid','verdict','settled','meter_closed','released','refunded','refund_claimed'));
alter table deferred_events drop constraint deferred_events_stage_check;
alter table deferred_events add constraint deferred_events_stage_check
  check (stage in ('opened','paid','verdict','settled','meter_closed','released','refunded','refund_claimed'));
