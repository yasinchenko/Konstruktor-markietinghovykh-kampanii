-- Empty by default for existing drafts: never infer the client brand from the
-- campaign title or the platform name. Filling it is required only before AI.
ALTER TABLE campaign ADD COLUMN organization_name text NOT NULL DEFAULT '';
ALTER TABLE campaign ADD CONSTRAINT campaign_organization_name_length
  CHECK (char_length(organization_name) <= 200);
