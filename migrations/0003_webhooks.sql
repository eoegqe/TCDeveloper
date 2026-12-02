CREATE TABLE IF NOT EXISTS tcdev_webhooks (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  challenge TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE(client_id,url)
);
CREATE TABLE IF NOT EXISTS tcdev_webhook_deliveries (
  id TEXT PRIMARY KEY,
  webhook_id TEXT NOT NULL REFERENCES tcdev_webhooks(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  next_attempt INTEGER NOT NULL,
  claimed_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  manual_retries INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','delivered','failed')),
  last_status INTEGER
);
CREATE INDEX IF NOT EXISTS tcdev_due_webhooks ON tcdev_webhook_deliveries(status,next_attempt);
CREATE INDEX IF NOT EXISTS tcdev_webhook_history ON tcdev_webhook_deliveries(webhook_id,created_at DESC);
CREATE TRIGGER IF NOT EXISTS tcdev_queue_release_webhooks
AFTER INSERT ON tcdev_app_releases
BEGIN
  INSERT INTO tcdev_webhook_deliveries(id,webhook_id,event,payload,created_at,next_attempt)
  SELECT id,webhook_id,'release.created',
    json_object('id',id,'event','release.created','sent_at',NEW.created_at,'data',json_object('client_id',NEW.client_id,'version',NEW.version)),
    timestamp_ms,timestamp_ms
  FROM (
    SELECT h.id || ':' || NEW.version AS id,
      h.id AS webhook_id,
      CAST(unixepoch('subsec')*1000 AS INTEGER) AS timestamp_ms
    FROM tcdev_webhooks h
    WHERE h.client_id=NEW.client_id AND h.verified_at IS NOT NULL
      AND (SELECT count(*) FROM tcdev_webhook_deliveries d WHERE d.webhook_id=h.id AND d.created_at>=CAST(unixepoch('subsec')*1000 AS INTEGER)-3600000)<60
    LIMIT 3
  );
END;
