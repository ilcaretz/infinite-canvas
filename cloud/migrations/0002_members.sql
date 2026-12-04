-- Members, invites and per-user media access (admin = a name in the USERS secret, member = a row in accounts).
CREATE TABLE IF NOT EXISTS accounts (
  name TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, pw TEXT NOT NULL,          -- pw = 'pbkdf2$iter$saltB64$hashB64'
  createdAt INTEGER NOT NULL, lastLoginAt INTEGER, disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS board_members (
  boardId TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE, name TEXT NOT NULL, addedAt INTEGER NOT NULL,
  PRIMARY KEY (boardId, name));
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, codeHash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,          -- 'invite' | 'reset'
  email TEXT NOT NULL DEFAULT '', boardId TEXT REFERENCES boards(id) ON DELETE CASCADE, name TEXT NOT NULL DEFAULT '',
  createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, usedAt INTEGER, usedBy TEXT, canceledAt INTEGER);
CREATE TABLE IF NOT EXISTS media_grants (
  mediaId TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY (mediaId, name));
