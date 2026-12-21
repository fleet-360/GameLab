-- 0005_admin_auth.sql
-- Admin sessions (game rule 15) and failed admin logins (Q22).

-- One row per sign-in. The session cookie carries the id and the expiry, signed
-- under a key derived from ADMIN_SESSION_SECRET and ADMIN_PASSWORD; every admin
-- route also checks this row, so logging out ends the session on the server,
-- even for a copied cookie (server/auth.ts).
CREATE TABLE admin_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- Set by logout. A revoked or expired session never becomes valid again.
  revoked_at timestamptz,
  CONSTRAINT admin_sessions_expiry CHECK (expires_at > created_at),
  CONSTRAINT admin_sessions_revoked_after_created CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

-- Expired sessions are deleted at the next sign-in.
CREATE INDEX admin_sessions_expires_at_idx ON admin_sessions (expires_at);

-- Failed admin logins of the last 15 minutes (Q22). A login is counted against
-- the client address, or, from a browser that signed in before, against its
-- device cookie, which has a limit of its own. Only an HMAC of the address or of
-- the device id is stored, never the address itself. Rows older than 15 minutes
-- are deleted as logins arrive.
CREATE TABLE admin_login_failures (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- address: the first x-forwarded-for entry, an IPv6 address cut to its /64.
  -- device:  the id in a signed device cookie.
  kind      text NOT NULL CHECK (kind IN ('address', 'device')),
  -- HMAC-SHA256 in lowercase hex, under a key derived from ADMIN_SESSION_SECRET.
  key_hash  text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  failed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_login_failures_key_idx ON admin_login_failures (kind, key_hash, failed_at);
CREATE INDEX admin_login_failures_failed_at_idx ON admin_login_failures (failed_at);
