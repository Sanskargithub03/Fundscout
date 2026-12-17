-- Marks eligibility rules loaded by a curated research script, so the script can replace its own rows idempotently
-- without touching rules added by hand in the admin screen.
ALTER TABLE opportunity_criteria ADD COLUMN curated_batch text;
CREATE INDEX opportunity_criteria_batch ON opportunity_criteria (curated_batch);
