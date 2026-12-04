-- A reply sent through a household's own QR is evidence of at least one scan.
-- Exclude shared Wise Pelican codes, even when a reply matched a household.
WITH candidates AS MATERIALIZED (
  SELECT h.id, h.campaign_id, f.created_at
  FROM mail_households h
  JOIN form_submissions f ON f.id = h.submission_id
  WHERE h.scans = 0
    AND f.form_id = 'mailer-reply'
    AND f.answers->>'Mailer code' = h.code
),
locked AS MATERIALIZED (
  SELECT c.id
  FROM mail_campaigns c
  WHERE c.id IN (SELECT campaign_id FROM candidates)
  ORDER BY c.id
  FOR UPDATE
),
recovered AS (
  UPDATE mail_households h
  SET scans = 1,
      first_scan_at = coalesce(h.first_scan_at, candidates.created_at),
      last_scan_at = coalesce(h.last_scan_at, candidates.created_at)
  FROM candidates JOIN locked ON locked.id = candidates.campaign_id
  WHERE h.id = candidates.id AND h.scans = 0
  RETURNING h.campaign_id
),
totals AS (
  SELECT campaign_id, count(*)::integer AS recovered_count
  FROM recovered
  GROUP BY campaign_id
)
UPDATE mail_campaigns c
SET scans = c.scans + totals.recovered_count,
    scanned_households = c.scanned_households + totals.recovered_count,
    updated_at = now()
FROM totals
WHERE c.id = totals.campaign_id;
