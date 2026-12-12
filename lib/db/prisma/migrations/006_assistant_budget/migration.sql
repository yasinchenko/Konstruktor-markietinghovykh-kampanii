CREATE TABLE assistant_usage (
  campaign_id uuid NOT NULL,
  request_id uuid NOT NULL,
  quota_key varchar(64) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, request_id)
);
CREATE INDEX assistant_usage_created_at_idx ON assistant_usage(created_at);
CREATE INDEX assistant_usage_quota_key_created_at_idx ON assistant_usage(quota_key, created_at);
INSERT INTO assistant_usage(campaign_id,request_id,quota_key,created_at)
SELECT campaign_id,request_id,quota_key,created_at FROM assistant_request
WHERE created_at >= now() - interval '48 hours';
