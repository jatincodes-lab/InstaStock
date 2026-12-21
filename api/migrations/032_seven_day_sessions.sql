UPDATE stockroom.sessions
   SET expires_at = now() + interval '7 days',
       idle_expires_at = now() + interval '7 days'
 WHERE revoked_at IS NULL
   AND expires_at > now()
   AND idle_expires_at > now();
