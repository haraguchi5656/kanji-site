-- ログインと候補の保存。作りはドット絵バトル（game-mock の 0001〜0003）と同じ。招待コードの表はない。
-- 合言葉・引き継ぎコードはそのものを置かず、SHA-256 の値だけを置く。

-- 使う人（匿名。名前だけ）
CREATE TABLE players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX players_created ON players(created_at);

-- 端末ごとのログイン
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX sessions_player ON sessions(player_id);
CREATE INDEX sessions_last_seen ON sessions(last_seen);

-- 候補（1 人 1 つ。中身は画面が決める JSON: marks・order・memo・name）
CREATE TABLE saves (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 引き継ぎコード（1 回だけ・30 分）
CREATE TABLE transfer_codes (
  code_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX transfer_codes_player ON transfer_codes(player_id);
CREATE INDEX transfer_codes_expires ON transfer_codes(expires_at);

-- パスキー（公開鍵だけ。秘密の鍵は使う人の端末から出ない）
CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,                 -- credential ID（base64url）
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,                     -- JSON の配列
  created_at INTEGER NOT NULL,
  last_used INTEGER
);
CREATE INDEX passkeys_player ON passkeys(player_id);

-- パスキーの登録・ログインで出した問題（challenge）。1 回だけ・5 分
CREATE TABLE webauthn_challenges (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('register', 'login')),
  player_id TEXT REFERENCES players(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX challenges_expires ON webauthn_challenges(expires_at);

-- 同じ接続元（IP）から 1 日に始めた数。IP そのものは置かず、その日だけの乱数と混ぜた SHA-256 だけを置く
CREATE TABLE day_salts (
  day TEXT PRIMARY KEY,                -- 日本時間の日付 YYYY-MM-DD
  salt TEXT NOT NULL
);
CREATE TABLE ip_starts (
  day TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, ip_hash)
);
