-- Replace the original status checks without depending on generated constraint names.
DO $$
DECLARE status_check record;
BEGIN
 FOR status_check IN
  SELECT conname FROM pg_constraint
  WHERE conrelid='chapters'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) LIKE '%content_status%'
 LOOP
  EXECUTE format('ALTER TABLE chapters DROP CONSTRAINT %I', status_check.conname);
 END LOOP;
END $$;
ALTER TABLE chapters ADD CONSTRAINT chapters_content_status_check
 CHECK(content_status IN('pending','complete','failed'));
ALTER TABLE chapters ADD CONSTRAINT chapters_content_state_check
 CHECK((content_status='complete' AND length(btrim(content_html))>0 AND content_html IS NOT NULL
   AND length(btrim(content_text))>0 AND content_text IS NOT NULL
   AND content_hash IS NOT NULL AND content_scraped_at IS NOT NULL)
 OR (content_status IN('pending','failed') AND content_html IS NULL AND content_text IS NULL
   AND content_hash IS NULL AND content_scraped_at IS NULL));
