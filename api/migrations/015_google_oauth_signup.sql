SET LOCAL search_path TO stockroom, public;

CREATE TABLE google_signup_attempts (
  token_hash text PRIMARY KEY,
  provider_subject text NOT NULL,
  email text NOT NULL,
  email_normalized text NOT NULL,
  hosted_domain text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX google_signup_attempts_expiry_idx ON google_signup_attempts(expires_at);
