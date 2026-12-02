CREATE TABLE IF NOT EXISTS tcdev_app_directory (
  client_id TEXT PRIMARY KEY REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 400)
);
CREATE TABLE IF NOT EXISTS tcdev_app_releases (
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  notes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (client_id,version)
);
CREATE TABLE IF NOT EXISTS tcdev_environments (
  parent_client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK(stage IN ('development','testing')),
  client_id TEXT NOT NULL UNIQUE REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  PRIMARY KEY(parent_client_id,stage)
);
CREATE TRIGGER IF NOT EXISTS tcdev_delete_environment_clients
BEFORE DELETE ON oauth_clients
BEGIN
  DELETE FROM oauth_clients WHERE client_id IN (SELECT client_id FROM tcdev_environments WHERE parent_client_id=OLD.client_id);
END;
CREATE TABLE IF NOT EXISTS tcdev_api_usage (
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  status INTEGER NOT NULL,
  request_count INTEGER NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  PRIMARY KEY(client_id,day,endpoint,status)
);
CREATE TABLE IF NOT EXISTS tcdev_sandbox_accounts (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  username TEXT NOT NULL,
  UNIQUE(client_id,username)
);
CREATE TABLE IF NOT EXISTS tcdev_sandbox_grants (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES tcdev_sandbox_accounts(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tcdev_collaborators (
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('viewer','release_editor')),
  PRIMARY KEY(client_id,user_id)
);
CREATE TABLE IF NOT EXISTS tcdev_collaborator_invites (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('viewer','release_editor')),
  expires_at INTEGER NOT NULL
);
