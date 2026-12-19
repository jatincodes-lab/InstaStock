ALTER TABLE stockroom.email_outbox
  ADD COLUMN dedupe_key text;

CREATE UNIQUE INDEX email_outbox_dedupe_key_uq
  ON stockroom.email_outbox(dedupe_key)
  WHERE dedupe_key IS NOT NULL;
