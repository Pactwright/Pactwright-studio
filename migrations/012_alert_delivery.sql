-- When an alert about this failing check reached OPS_ALERT_WEBHOOK; null if none did. ROADMAP S-43, studio#172.
--
-- Whether an earlier alert arrived was never stored, so a signal that is already failing when this runs is
-- alerted once more.

alter table ops_probe_runs add column alert_delivered_at timestamptz;
