CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  at INTEGER NOT NULL,
  state TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS by_bucket ON receipts(bucket,at);
CREATE INDEX IF NOT EXISTS by_time ON receipts(at);
