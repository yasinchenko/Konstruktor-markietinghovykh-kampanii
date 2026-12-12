-- Recipient volumes are supplied by the campaign author, never inferred by AI.
ALTER TABLE segment ADD COLUMN planned_count integer;
ALTER TABLE segment ADD CONSTRAINT segment_planned_count_check
  CHECK (planned_count IS NULL OR planned_count BETWEEN 0 AND 10000);
-- Preserve previously generated/imported assignments, without regenerating IDs.
UPDATE segment s SET planned_count = p.total
FROM (SELECT segment_id, count(*)::integer AS total FROM participant GROUP BY segment_id) p
WHERE s.id = p.segment_id;
