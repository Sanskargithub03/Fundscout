-- FundScout core schema. All money stored as numeric in the stated currency (no FX conversion).
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  display_name text NOT NULL,
  password_hash text NOT NULL,
  platform_role text NOT NULL DEFAULT 'user' CHECK (platform_role IN ('user','curator','platform_admin')),
  mfa_secret_enc text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  legal_name text NOT NULL,
  trading_name text,
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  deletion_requested_at timestamptz
);

CREATE TABLE memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','fundraiser','viewer')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);

-- Exceptional, time-boxed support access granted by a workspace owner to a platform admin.
CREATE TABLE support_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  admin_user_id uuid NOT NULL REFERENCES users(id),
  granted_by uuid NOT NULL REFERENCES users(id),
  reason text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE startup_profiles (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  website text,
  country_of_incorporation text,
  operating_geographies text[] NOT NULL DEFAULT '{}',
  incorporation_date date,
  entity_type text,
  description text,
  mission text,
  sector text,
  sub_sector text,
  business_model text,
  customer_type text,
  stage text,
  technology_focus text[] NOT NULL DEFAULT '{}',
  themes text[] NOT NULL DEFAULT '{}',
  field_status jsonb NOT NULL DEFAULT '{}', -- per-field verification: self_reported|verified|unknown
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Time-varying, evidence-tracked facts (revenue, team size, customers...). Never overwritten: superseded.
CREATE TABLE profile_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  key text NOT NULL,
  value_num numeric,
  value_text text,
  currency text,
  period text,
  valid_from date,
  verification text NOT NULL DEFAULT 'self_reported' CHECK (verification IN ('self_reported','verified','unknown')),
  origin text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','deck')),
  source_document_version_id uuid,
  source_excerpt text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  superseded_at timestamptz
);
CREATE INDEX ON profile_facts (workspace_id, key) WHERE superseded_at IS NULL;

CREATE TABLE funding_preferences (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  funding_types text[] NOT NULL DEFAULT '{}',
  stages text[] NOT NULL DEFAULT '{}',
  target_amount numeric,
  currency text DEFAULT 'INR',
  instrument text,
  timeline text,
  use_of_funds text,
  geo_scope text NOT NULL DEFAULT 'india_only' CHECK (geo_scope IN ('india_only','india_plus_international')),
  intl_priority text NOT NULL DEFAULT 'india_first' CHECK (intl_priority IN ('india_first','balanced','international_first')),
  weights jsonb,
  blocker_policy text NOT NULL DEFAULT 'flag_and_rank_lower' CHECK (blocker_policy IN ('flag_only','flag_and_rank_lower')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Public catalog --------------------------------------------------------------
CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  category text NOT NULL,
  website text,
  description text,
  geographies text[] NOT NULL DEFAULT '{}',
  sectors text[] NOT NULL DEFAULT '{}',
  support_types text[] NOT NULL DEFAULT '{}',
  stages text[] NOT NULL DEFAULT '{}',
  accepts_rolling_pitches text NOT NULL DEFAULT 'unknown' CHECK (accepts_rolling_pitches IN ('confirmed','not_stated','unknown')),
  submission_route text,
  evidence_urls text[] NOT NULL DEFAULT '{}',
  verification text NOT NULL DEFAULT 'unconfirmed' CHECK (verification IN ('verified','secondary','unconfirmed','unavailable')),
  last_checked_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  name text NOT NULL,
  url text NOT NULL,
  connector_type text NOT NULL CHECK (connector_type IN ('manual','http_page','rss')),
  access_notes text,          -- terms, robots, API notes
  cadence_hours int NOT NULL DEFAULT 24 CHECK (cadence_hours >= 1),
  freshness_days int NOT NULL DEFAULT 14 CHECK (freshness_days >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','error')),
  config jsonb NOT NULL DEFAULT '{}',
  last_run_at timestamptz,
  last_success_at timestamptz,
  last_error text,
  consecutive_failures int NOT NULL DEFAULT 0,
  is_demo boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE source_observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  url text NOT NULL,
  final_url text,
  observed_at timestamptz NOT NULL DEFAULT now(),
  http_status int,
  fetch_status text NOT NULL CHECK (fetch_status IN ('ok','unchanged','blocked','error','robots_disallowed')),
  content_hash text,
  content_bytes int,
  storage_key text,
  changed boolean NOT NULL DEFAULT false,
  error text
);
CREATE INDEX ON source_observations (source_id, observed_at DESC);

CREATE FUNCTION fs_join(text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT coalesce(array_to_string($1, ' '), '') $$;

CREATE TABLE opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id) ON DELETE SET NULL,
  name text NOT NULL,
  lead_type text NOT NULL CHECK (lead_type IN ('open_call','rolling_confirmed','potential_investor','availability_unknown','historical')),
  category text NOT NULL CHECK (category IN ('grant','government_scheme','equity','debt','accelerator','prize','other')),
  summary text,
  instrument text,
  geographies text[] NOT NULL DEFAULT '{}',   -- ISO-ish codes: IN, IN-MH, GLOBAL, ...
  is_international boolean NOT NULL DEFAULT false,
  sectors text[] NOT NULL DEFAULT '{}',
  stages text[] NOT NULL DEFAULT '{}',
  entity_types text[] NOT NULL DEFAULT '{}',
  themes text[] NOT NULL DEFAULT '{}',
  amount_min numeric,
  amount_max numeric,
  currency text,
  amount_text text,
  terms_text text,
  application_url text,
  application_steps text,
  required_documents text[] NOT NULL DEFAULT '{}',
  deck_requirements jsonb NOT NULL DEFAULT '[]', -- [{id, label, keywords[], explicit, source_url, quote}]
  open_date date,
  deadline_at timestamptz,
  deadline_timezone text,
  deadline_basis text NOT NULL DEFAULT 'unknown' CHECK (deadline_basis IN ('confirmed','source_reported','inferred','rolling','unknown')),
  status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('upcoming','open','rolling','closed','paused','announced','unknown','stale')),
  historical_startup text,
  historical_description text,
  historical_date text,
  last_checked_at timestamptz,
  freshness_days int,
  confidence text NOT NULL DEFAULT 'medium' CHECK (confidence IN ('high','medium','low')),
  verification text NOT NULL DEFAULT 'unconfirmed' CHECK (verification IN ('verified','secondary','unconfirmed','unavailable')),
  review_state text NOT NULL DEFAULT 'needs_review' CHECK (review_state IN ('draft','needs_review','published','rejected')),
  duplicate_of uuid REFERENCES opportunities(id),
  is_demo boolean NOT NULL DEFAULT false,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name,'')), 'A') ||
    setweight(to_tsvector('english', coalesce(summary,'')), 'B') ||
    setweight(to_tsvector('english', fs_join(sectors) || ' ' || fs_join(themes)), 'B') ||
    setweight(to_tsvector('english', coalesce(terms_text,'') || ' ' || coalesce(historical_startup,'')), 'C')
  ) STORED
);
CREATE INDEX ON opportunities USING gin (search);
CREATE INDEX ON opportunities (review_state, lead_type);

CREATE TABLE opportunity_criteria (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  key text NOT NULL,          -- revenue_annual, team_size, company_age_years, country_of_incorporation, entity_type, stage, sector, custom
  label text NOT NULL,
  operator text NOT NULL CHECK (operator IN ('gte','lte','eq','in','exists','manual')),
  value_num numeric,
  value_text text,
  value_list text[],
  currency text,
  hard boolean NOT NULL DEFAULT true,
  source_wording text,
  evidence_url text,
  confidence text NOT NULL DEFAULT 'medium' CHECK (confidence IN ('high','medium','low'))
);

CREATE TABLE opportunity_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  source_id uuid REFERENCES sources(id) ON DELETE SET NULL,
  url text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT now(),
  evidence_quote text,
  verification text NOT NULL DEFAULT 'unconfirmed' CHECK (verification IN ('verified','secondary','unconfirmed','unavailable'))
);

CREATE TABLE opportunity_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  version int NOT NULL,
  snapshot jsonb NOT NULL,
  changed_fields text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (opportunity_id, version)
);

CREATE TABLE review_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('low_confidence','critical_change','stale','broken_link','duplicate','source_error','source_changed','new_extraction')),
  opportunity_id uuid REFERENCES opportunities(id) ON DELETE CASCADE,
  source_id uuid REFERENCES sources(id) ON DELETE CASCADE,
  details jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','resolved','dismissed')),
  resolved_by uuid REFERENCES users(id),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX review_items_open_unique ON review_items (kind, coalesce(opportunity_id, '00000000-0000-0000-0000-000000000000'), coalesce(source_id, '00000000-0000-0000-0000-000000000000')) WHERE state = 'open';

-- Private workspace data ------------------------------------------------------
CREATE TABLE saved_items (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('saved','dismissed')),
  pipeline_stage text CHECK (pipeline_stage IN ('to_research','researching','ready_to_pitch','pitched','in_conversation','passed')),
  notes text,
  seen_version int,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, opportunity_id)
);

CREATE TABLE matches (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES opportunities(id) ON DELETE CASCADE,
  opportunity_version int NOT NULL,
  fit_score int NOT NULL,
  ranking_score numeric NOT NULL,
  eligibility text NOT NULL,
  factors jsonb NOT NULL,
  scoring_version text NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, opportunity_id)
);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pitch_deck','financials','business_plan','certificate','screenshot','other')),
  is_master_deck boolean NOT NULL DEFAULT false,
  derived_from_document_id uuid REFERENCES documents(id),
  derived_from_version_id uuid,
  opportunity_id uuid REFERENCES opportunities(id) ON DELETE SET NULL,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  version int NOT NULL,
  storage_key text NOT NULL,
  filename text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('clean','not_scanned','quarantined')),
  change_note text,
  extracted_text text,       -- private; used for deck comparison only, never for training
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);

CREATE TABLE deck_extractions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  document_version_id uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending','proposed','failed','reviewed')),
  method text NOT NULL,
  consent_by uuid REFERENCES users(id),
  consent_at timestamptz NOT NULL,
  proposals jsonb NOT NULL DEFAULT '[]',  -- [{field, value, excerpt, page, confidence}]
  error text,
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE intake_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('url','image')),
  submitted_url text,
  document_version_id uuid REFERENCES document_versions(id) ON DELETE SET NULL,
  status text NOT NULL CHECK (status IN ('pending','extracted','failed','confirmed','discarded')),
  error text,
  final_url text,
  extracted jsonb NOT NULL DEFAULT '{}',
  qr_codes jsonb NOT NULL DEFAULT '[]',
  confirmed jsonb,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Private opportunities a workspace captured itself (from intake). Not in the public catalog.
ALTER TABLE opportunities ADD COLUMN owner_workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE;

CREATE TABLE applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  opportunity_id uuid REFERENCES opportunities(id) ON DELETE SET NULL,
  opportunity_version int,
  opportunity_snapshot jsonb NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'researching' CHECK (status IN ('researching','interested','preparing','submitted','in_review','next_stage','awarded','rejected','withdrawn','archived')),
  deadline_at timestamptz,
  submitted_at timestamptz,
  follow_up_at date,
  notes text,
  answers jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE application_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL,
  note text,
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE submission_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  submitted_at timestamptz NOT NULL,
  recorded_by uuid NOT NULL REFERENCES users(id),
  items jsonb NOT NULL,     -- [{document_version_id, document_title, filename, version, sha256, size_bytes, uploaded_at, uploaded_by}]
  answers jsonb NOT NULL DEFAULT '[]',
  opportunity_snapshot jsonb NOT NULL,
  user_confirmation text NOT NULL,
  receipt_evidence text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Submission snapshots are immutable. (Workspace deletion cascades are still allowed.)
CREATE FUNCTION forbid_snapshot_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'submission snapshots are immutable';
END $$;
CREATE TRIGGER submission_snapshots_immutable BEFORE UPDATE ON submission_snapshots
  FOR EACH ROW EXECUTE FUNCTION forbid_snapshot_update();

-- Document versions referenced by a snapshot must not be deleted individually.
CREATE TABLE notification_prefs (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  in_app jsonb NOT NULL DEFAULT '{"high_fit":true,"deadline":true,"saved_change":true,"follow_up":true,"extraction":true}',
  email_enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id, workspace_id)
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event text NOT NULL,
  title text NOT NULL,
  link text,
  dedupe_key text,
  read_at timestamptz,
  emailed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, dedupe_key)
);

CREATE TABLE jobs (
  id bigserial PRIMARY KEY,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  idempotency_key text UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','dead')),
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts int NOT NULL DEFAULT 0,
  max_attempts int NOT NULL DEFAULT 5,
  locked_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX ON jobs (status, run_at);

-- Append-only audit log. Metadata must never contain document contents or financial values.
CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  actor_user_id uuid,
  workspace_id uuid,
  action text NOT NULL,
  object_type text,
  object_id text,
  ip text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION forbid_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_change();

-- express-session store (connect-pg-simple)
CREATE TABLE "session" (
  "sid" varchar NOT NULL COLLATE "default" PRIMARY KEY,
  "sess" json NOT NULL,
  "expire" timestamp(6) NOT NULL
);
CREATE INDEX "IDX_session_expire" ON "session" ("expire");
