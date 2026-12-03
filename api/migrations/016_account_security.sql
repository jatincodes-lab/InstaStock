SET LOCAL search_path TO stockroom, public;

ALTER TABLE stockroom.users
  ADD COLUMN password_login_enabled boolean NOT NULL DEFAULT true;

UPDATE stockroom.users u
   SET password_login_enabled=false
 WHERE EXISTS (
   SELECT 1 FROM stockroom.oauth_identities i
    WHERE i.user_id=u.id AND i.provider='google'
 );

ALTER TABLE stockroom.google_oauth_attempts
  ADD COLUMN intent text NOT NULL DEFAULT 'signin' CHECK (intent IN ('signin','link')),
  ADD COLUMN user_id uuid REFERENCES stockroom.users(id) ON DELETE CASCADE,
  ADD COLUMN session_id uuid REFERENCES stockroom.sessions(id) ON DELETE CASCADE,
  ADD CONSTRAINT google_oauth_attempts_intent_owner_check CHECK (
    (intent='signin' AND user_id IS NULL AND session_id IS NULL) OR
    (intent='link' AND user_id IS NOT NULL AND session_id IS NOT NULL)
  );

CREATE INDEX google_oauth_attempts_session_idx ON stockroom.google_oauth_attempts(session_id) WHERE session_id IS NOT NULL;
