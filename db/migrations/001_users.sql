-- Phase 2: NextAuth users table.
--
-- Replaces the implicit dependency on Supabase Auth's `auth.users`.
-- Apply ONCE in MSSQL before flipping AUTH_BACKEND=nextauth in env.
--
-- The `id` UUID matches the existing websites.user_id / compat_builds.user_id
-- shape so existing rows keep their FK pointers when you migrate user
-- accounts (a one-time backfill — see scripts/migrate-users-to-mssql.ts).

CREATE TABLE dbo.hwm_users (
  id              uniqueidentifier  NOT NULL CONSTRAINT pk_users PRIMARY KEY DEFAULT NEWSEQUENTIALID(),
  email           NVARCHAR(320)     NOT NULL CONSTRAINT uq_users_email UNIQUE,
  -- bcrypt hash with cost 12+ — 60-char strings, but we leave headroom
  -- for argon2 / scrypt if we ever migrate the hash algorithm.
  password_hash   NVARCHAR(200)     NOT NULL,
  name            NVARCHAR(80)      NULL,
  is_admin        BIT               NOT NULL DEFAULT 0,
  created_at      DATETIME2(3)      NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_at      DATETIME2(3)      NOT NULL DEFAULT SYSUTCDATETIME()
);

-- updated_at trigger (parity with the existing websites trigger).
GO
CREATE OR ALTER TRIGGER trg_users_updated_at
ON dbo.hwm_users
AFTER UPDATE
AS
BEGIN
  SET NOCOUNT ON;
  IF NOT UPDATE(updated_at)
    UPDATE u SET updated_at = SYSUTCDATETIME()
      FROM dbo.hwm_users u JOIN inserted i ON i.id = u.id;
END
GO

PRINT 'users table created.';
