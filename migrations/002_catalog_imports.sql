-- Research leads imported from user-supplied lists. Rows are UNVERIFIED until a curator records an official URL
-- and check date. Their notes are never shown to startups as facts; only verified organisations/sources/opportunities are.
CREATE TABLE catalog_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch text NOT NULL,                 -- e.g. file name + import date
  row_no int NOT NULL,                 -- original "No." column
  name text NOT NULL,
  original_type text,
  original_stage_focus text,
  original_base text,
  original_notes text,
  original_row jsonb NOT NULL,         -- every original column, untouched
  mapped_category text NOT NULL,       -- organisations.category value we would use
  priority int,                        -- verification order (lower first); null = not yet scheduled
  status text NOT NULL DEFAULT 'unverified' CHECK (status IN ('unverified','verified','needs_follow_up','not_found','excluded')),
  official_url text,
  evidence_url text,
  evidence_note text,                  -- what the official page says (short, paraphrased or quoted)
  discrepancy_note text,               -- where the list's notes differ from the official source
  verified_at timestamptz,
  verified_by text,                    -- curator name, or 'research session'
  organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  source_id uuid REFERENCES sources(id) ON DELETE SET NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch, row_no)
);
CREATE INDEX ON catalog_imports (status, priority);

