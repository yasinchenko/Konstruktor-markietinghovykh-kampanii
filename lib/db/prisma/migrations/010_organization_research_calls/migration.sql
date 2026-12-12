-- Company research is a separate, source-cited phase, not an automatic retry.
ALTER TABLE campaign_job DROP CONSTRAINT campaign_job_reserved_calls_check;
ALTER TABLE campaign_job ADD CONSTRAINT campaign_job_reserved_calls_check
  CHECK (reserved_calls BETWEEN 1 AND 3);
ALTER TABLE ai_call DROP CONSTRAINT ai_call_phase_check;
ALTER TABLE ai_call ADD CONSTRAINT ai_call_phase_check
  CHECK (phase IN ('research', 'prepare', 'review'));
