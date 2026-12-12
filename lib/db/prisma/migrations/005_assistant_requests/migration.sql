CREATE TABLE assistant_request (
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  request_id uuid NOT NULL,
  fingerprint varchar(64) NOT NULL,
  quota_key varchar(64) NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, request_id),
  CHECK ((status = 'pending' AND result IS NULL) OR (status <> 'pending' AND result IS NOT NULL))
);
CREATE INDEX assistant_request_created_at_idx ON assistant_request(created_at);
CREATE INDEX assistant_request_quota_key_created_at_idx ON assistant_request(quota_key, created_at);
