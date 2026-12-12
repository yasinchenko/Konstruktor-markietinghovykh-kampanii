-- Nullable addition: existing briefs and module selections remain unchanged.
ALTER TABLE campaign ADD COLUMN emotion text;
ALTER TABLE campaign ADD CONSTRAINT campaign_emotion_check
  CHECK (emotion IS NULL OR emotion IN (
    'gratitude', 'joy', 'surprise', 'care', 'curiosity', 'calm'
  ));
