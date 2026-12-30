CREATE TABLE IF NOT EXISTS test_runs (
  id TEXT PRIMARY KEY,
  target_url TEXT NOT NULL,
  config_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending|running|completed|stopped|failed
  started_at TEXT,
  ended_at TEXT,
  stop_reason TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  test_run_id TEXT NOT NULL REFERENCES test_runs(id),
  scenario TEXT NOT NULL, -- always 'multi-tab': one session opens one tab per entry route
  status TEXT NOT NULL DEFAULT 'running', -- running|completed|failed
  started_at TEXT NOT NULL,
  ended_at TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS page_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  test_run_id TEXT NOT NULL REFERENCES test_runs(id),
  scenario TEXT, -- which tab this came from: direct, google, bing, duckduckgo, ...
  url TEXT NOT NULL,
  http_status INTEGER,
  success INTEGER NOT NULL DEFAULT 0,
  dns_ms REAL,
  connect_ms REAL,
  ttfb_ms REAL,
  dom_content_loaded_ms REAL,
  full_load_ms REAL,
  navigation_ms REAL,
  js_errors INTEGER DEFAULT 0,
  failed_requests INTEGER DEFAULT 0,
  visited_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS server_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  test_run_id TEXT NOT NULL REFERENCES test_runs(id),
  captured_at TEXT NOT NULL,
  cpu_percent REAL,
  ram_percent REAL,
  ram_used_mb REAL,
  network_rx_kbps REAL,
  network_tx_kbps REAL,
  concurrent_connections INTEGER,
  source TEXT NOT NULL DEFAULT 'agent' -- agent|unavailable
);

CREATE INDEX IF NOT EXISTS idx_page_visits_test_run ON page_visits(test_run_id);
CREATE INDEX IF NOT EXISTS idx_sessions_test_run ON sessions(test_run_id);
CREATE INDEX IF NOT EXISTS idx_server_metrics_test_run ON server_metrics(test_run_id);
