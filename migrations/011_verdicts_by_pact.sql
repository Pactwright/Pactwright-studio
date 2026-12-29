-- A verdict belongs to a pact and a milestone, not to an envelope hash. ROADMAP S-42, studio#171.
--
-- Two pacts with the same condition and the same delivered files get the same envelope hash
-- (Pactwright-Kit#421). With the hash as the primary key only the first of their verdicts could be stored:
-- the indexer's insert skipped the second without a message, and that pact's receipt was then built
-- without its envelope hash, so its leaf was wrong.
--
-- The new key replaces a unique constraint on the same two columns, so no existing row can break it. Rows
-- that were skipped before this ran are not in the table: `pnpm db:repair-verdicts` lists and restores them.

alter table verdicts drop constraint verdicts_pkey;
alter table verdicts drop constraint verdicts_pact_id_milestone_key;
alter table verdicts add primary key (pact_id, milestone);

-- Stated here because it used to come with the primary key.
alter table verdicts alter column envelope_hash set not null;
create index verdicts_envelope_hash on verdicts (envelope_hash);
