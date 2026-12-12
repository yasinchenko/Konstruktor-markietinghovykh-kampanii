-- Additive only: preserve all existing CHECKs, composite FKs and partial indexes.
CREATE TABLE audience_operation (
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, request_id)
);
