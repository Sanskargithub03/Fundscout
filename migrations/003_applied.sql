-- "Already applied" marker. applied_year records the calendar year (IST) the team applied in.
-- quick_marked = the row was created only by the "Already applied" button (undo deletes it).
ALTER TABLE applications ADD COLUMN applied_year int CHECK (applied_year BETWEEN 2000 AND 2100),
  ADD COLUMN quick_marked boolean NOT NULL DEFAULT false;
CREATE INDEX applications_ws_opp ON applications (workspace_id, opportunity_id);
