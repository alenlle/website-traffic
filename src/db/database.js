'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config/defaults');

const dbDir = path.dirname(config.dbPath);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
db.exec(schema);

// Migration: add page_visits.scenario if an older DB file predates it.
const pageVisitsColumns = db.prepare('PRAGMA table_info(page_visits)').all().map((c) => c.name);
if (!pageVisitsColumns.includes('scenario')) {
  db.exec('ALTER TABLE page_visits ADD COLUMN scenario TEXT');
}

const statements = {
  insertTestRun: db.prepare(
    `INSERT INTO test_runs (id, target_url, config_json, status, started_at)
     VALUES (@id, @target_url, @config_json, @status, @started_at)`
  ),
  updateTestRunStatus: db.prepare(
    `UPDATE test_runs SET status = @status, ended_at = @ended_at, stop_reason = @stop_reason WHERE id = @id`
  ),
  getTestRun: db.prepare(`SELECT * FROM test_runs WHERE id = ?`),
  listTestRuns: db.prepare(`SELECT * FROM test_runs ORDER BY started_at DESC LIMIT ?`),

  insertSession: db.prepare(
    `INSERT INTO sessions (id, test_run_id, scenario, status, started_at)
     VALUES (@id, @test_run_id, @scenario, @status, @started_at)`
  ),
  updateSession: db.prepare(
    `UPDATE sessions SET status = @status, ended_at = @ended_at, error = @error WHERE id = @id`
  ),

  insertPageVisit: db.prepare(
    `INSERT INTO page_visits
      (session_id, test_run_id, scenario, url, http_status, success, dns_ms, connect_ms, ttfb_ms,
       dom_content_loaded_ms, full_load_ms, navigation_ms, js_errors, failed_requests, visited_at)
     VALUES
      (@session_id, @test_run_id, @scenario, @url, @http_status, @success, @dns_ms, @connect_ms, @ttfb_ms,
       @dom_content_loaded_ms, @full_load_ms, @navigation_ms, @js_errors, @failed_requests, @visited_at)`
  ),

  insertServerMetric: db.prepare(
    `INSERT INTO server_metrics
      (test_run_id, captured_at, cpu_percent, ram_percent, ram_used_mb, network_rx_kbps,
       network_tx_kbps, concurrent_connections, source)
     VALUES
      (@test_run_id, @captured_at, @cpu_percent, @ram_percent, @ram_used_mb, @network_rx_kbps,
       @network_tx_kbps, @concurrent_connections, @source)`
  ),

  pageVisitsForRun: db.prepare(`SELECT * FROM page_visits WHERE test_run_id = ? ORDER BY visited_at`),
  sessionsForRun: db.prepare(`SELECT * FROM sessions WHERE test_run_id = ? ORDER BY started_at`),
  serverMetricsForRun: db.prepare(`SELECT * FROM server_metrics WHERE test_run_id = ? ORDER BY captured_at`),
};

module.exports = { db, statements };
