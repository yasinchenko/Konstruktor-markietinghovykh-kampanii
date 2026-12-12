BEGIN;

-- Refuse to truncate or silently discard images accepted under the old 5 MiB limit.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM asset WHERE octet_length(data) > 5000000) THEN
    RAISE EXCEPTION 'Existing images exceed 5000000 bytes; obtain an explicit migration decision before proceeding';
  END IF;
END $$;
ALTER TABLE asset DROP CONSTRAINT asset_check;
ALTER TABLE asset ADD CONSTRAINT asset_check
  CHECK (mime IN ('image/png','image/jpeg','image/webp') AND octet_length(data) BETWEEN 1 AND 5000000);
ALTER TABLE sector DROP CONSTRAINT sector_check;
ALTER TABLE sector ADD CONSTRAINT sector_check
  CHECK (position > 0 AND weight BETWEEN 0 AND 10000 AND color ~ '^#[0-9A-Fa-f]{6}$');

CREATE TABLE campaign_proposal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  parent_id uuid,
  basis_revision integer NOT NULL CHECK (basis_revision > 0),
  brief_snapshot jsonb NOT NULL,
  applied_snapshot jsonb,
  applied_revision integer,
  status text NOT NULL CHECK (status IN ('prepared','checked','needs_clarification','approved','rejected')),
  plan jsonb NOT NULL,
  findings jsonb NOT NULL,
  reviewed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,id),
  FOREIGN KEY (campaign_id,parent_id) REFERENCES campaign_proposal(campaign_id,id)
);
CREATE INDEX campaign_proposal_campaign_created_idx ON campaign_proposal(campaign_id,created_at);
ALTER TABLE campaign ADD COLUMN selected_proposal_id uuid, ADD COLUMN release_edition jsonb;
ALTER TABLE campaign ADD CONSTRAINT selected_proposal_scope
  FOREIGN KEY(id,selected_proposal_id) REFERENCES campaign_proposal(campaign_id,id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE proposal_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  proposal_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('edit','review','approve','apply','reject')),
  request_id uuid NOT NULL,
  acknowledged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(campaign_id,proposal_id) REFERENCES campaign_proposal(campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX proposal_event_campaign_proposal_idx ON proposal_event(campaign_id,proposal_id);

-- Neither jobs nor usage receipts contain prompts, participant IDs, keys or tokens.
-- No campaign FK: guest cleanup must not reset the financial safety limits.
CREATE TABLE campaign_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL,
  request_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  action text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  message text NOT NULL DEFAULT '',
  reserved_calls integer NOT NULL CHECK (reserved_calls BETWEEN 1 AND 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,request_id)
);
CREATE INDEX campaign_job_status_created_idx ON campaign_job(status,created_at);
CREATE TABLE ai_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES campaign_job(id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('prepare','review')),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','started','succeeded','failed')),
  provider_response_id text,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_call_job_idx ON ai_call(job_id);
CREATE TABLE workspace_operation (
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(campaign_id,request_id)
);
CREATE TABLE game_visit (
  participant_id uuid NOT NULL REFERENCES participant(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(participant_id,request_id)
);
COMMIT;
