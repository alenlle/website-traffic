#!/usr/bin/env node
'use strict';

// Headless, non-interactive entry point - runs one bounded load test and
// exits. No dashboard, no WebSocket: built for environments without a
// reachable browser URL, e.g. a GitHub Actions workflow_dispatch run.
// Config comes from env vars (see README's "Running from the CLI" section)
// so a workflow's `inputs:` can be passed straight through.

const config = require('./config/defaults');
const { getEnabledSearchEngines } = require('./config/searchEngines');
const { LoadTestEngine } = require('./engine/loadTestEngine');
const { parseKeywords, parseBacklinks } = require('./utils/parseInput');
const logger = require('./utils/logger');

const env = process.env;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function numOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && value !== undefined && value !== '' ? n : fallback;
}

async function main() {
  if (!config.authorizedDomains.length) {
    throw new Error('AUTHORIZED_DOMAINS is empty - set it before running a test (env var or .env).');
  }

  const testConfig = {
    ...config.testDefaults,
    targetUrl: env.TARGET_URL || config.testDefaults.targetUrl,
    searchKeywords: env.SEARCH_KEYWORDS ?? config.testDefaults.searchKeywords,
    backlinkUrls: env.BACKLINK_URLS ?? config.testDefaults.backlinkUrls,
    totalSessions: numOr(env.TOTAL_SESSIONS, config.testDefaults.totalSessions),
    maxConcurrentSessions: numOr(env.MAX_CONCURRENT_SESSIONS, config.testDefaults.maxConcurrentSessions),
    rampUpSeconds: numOr(env.RAMP_UP_SECONDS, config.testDefaults.rampUpSeconds),
    testDurationSeconds: numOr(env.TEST_DURATION_SECONDS, config.testDefaults.testDurationSeconds),
    cooldownSeconds: numOr(env.COOLDOWN_SECONDS, config.testDefaults.cooldownSeconds),
    pagesPerSession: numOr(env.PAGES_PER_SESSION, config.testDefaults.pagesPerSession),
    // There is no display in CI - always headless here regardless of the
    // dashboard default, which assumes a local desktop session.
    headless: true,
  };
  testConfig.keywordsList = parseKeywords(testConfig.searchKeywords);
  testConfig.backlinksList = parseBacklinks(testConfig.backlinkUrls);

  const searchEngines = getEnabledSearchEngines();

  const engine = new LoadTestEngine({
    config: testConfig,
    authorizedDomains: config.authorizedDomains,
    safety: config.safety,
    serverAgentUrl: config.serverAgentUrl,
    serverAgentToken: config.serverAgentToken,
    searchEngines,
  });

  const stopForSignal = (signal) => {
    logger.warn(`Received ${signal}, stopping test early`);
    engine.stop('manual_stop').finally(() => process.exit(1));
  };
  process.on('SIGINT', () => stopForSignal('SIGINT'));
  process.on('SIGTERM', () => stopForSignal('SIGTERM'));

  const testRunId = await engine.start();
  logger.info('CLI load test started', { testRunId, targetUrl: testConfig.targetUrl });

  while (engine.status === 'running' || engine.status === 'stopping') {
    await sleep(2000);
  }

  const snapshot = engine.getSnapshot();
  console.log('\n--- Load test summary ---');
  console.log(JSON.stringify(snapshot, null, 2));

  if (snapshot.status !== 'completed') {
    logger.error('Test did not finish cleanly', { status: snapshot.status });
    process.exitCode = 1;
  }
}

main().catch((err) => {
  logger.error('CLI load test failed', { error: err.message });
  console.error(err);
  process.exitCode = 1;
});
