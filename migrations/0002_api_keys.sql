CREATE TABLE IF NOT EXISTS tcdev_api_keys (
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  key_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS tcdev_one_active_api_key ON tcdev_api_keys(client_id) WHERE expires_at IS NULL;
