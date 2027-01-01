CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_bucket ON receipts(bucket,at);
CREATE INDEX IF NOT EXISTS by_time ON receipts(at);

-- A single device-signed credential envelope, encrypted with a Worker-only key.
CREATE TABLE IF NOT EXISTS mac_qq_enrollment (
  id INTEGER PRIMARY KEY CHECK (id=1),
  stamp INTEGER NOT NULL,
  packet TEXT
);
