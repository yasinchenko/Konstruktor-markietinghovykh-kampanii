BEGIN;

-- SERIAL fills existing rows and uses a concurrency-safe sequence for new ones.
-- UUIDs, references, owners, revisions and links are not changed.
ALTER TABLE campaign ADD COLUMN campaign_number SERIAL NOT NULL;
ALTER TABLE campaign ADD CONSTRAINT campaign_campaign_number_key UNIQUE (campaign_number);
ALTER TABLE campaign ADD CONSTRAINT campaign_number_positive CHECK (campaign_number > 0);

COMMIT;
