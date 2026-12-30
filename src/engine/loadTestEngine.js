'use strict';

const crypto = require('crypto');
const { chromium } = require('playwright');
const { statements } = require('../db/database');
const { assertAuthorizedUrl } = require('./domainAuthorization');
const { runSession } = require('./sessionRunner');
const { ServerMonitor } = require('./serverMonitor');
const logger = require('../utils/logger');

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return null;
  const idx = Math.min(sortedValues.length - 1, Math.ceil((p / 100) * sortedValues.length) - 1);
  return sortedValues[Math.max(0, idx)];
}

class LoadTestEngine {
  constructor({ config, authorizedDomains, safety, serverAgentUrl, serverAgentToken, searchEngines, broadcast }) {
    this.id = crypto.randomUUID();
    this.config = config;
    this.authorizedDomains = authorizedDomains;
    this.safety = safety;
    this.searchEngines = searchEngines || [];
    this.broadcast = broadcast || (() => {});
    this.controller = new AbortController();

    this.browser = null;
    this.serverMonitor = new ServerMonitor({
      agentUrl: serverAgentUrl,
      agentToken: serverAgentToken,
      onSample: (sample) => this._onServerMetric(sample),
    });

    // simple per-entry-tab counters: how many tabs fully completed via each route
    const scenarioCompleted = { direct: 0 };
    for (const engine of this.searchEngines) scenarioCompleted[engine.name] = 0;
    if (this.config.backlinksList && this.config.backlinksList.length) scenarioCompleted.backlink = 0;

    this.stats = {
      sessionsStarted: 0,
      sessionsCompleted: 0,
      sessionsFailed: 0,
      activeSessions: 0,
      pageVisits: 0,
      pageVisitsSuccess: 0,
      pageVisitsFailed: 0,
      responseSamples: [],
      lastServerMetric: null,
      scenarioCompleted,
      challengesHit: 0, // anti-bot challenges detected and skipped (never solved/bypassed)
      backlinksChecked: 0, // backlink tabs run so far (link-health check)
      backlinksBroken: 0, // of those, how many didn't actually have your link on the page
    };

    this.status = 'pending';
    this.tickTimer = null;
    this.startedAt = null;
  }

  async start() {
    assertAuthorizedUrl(this.config.targetUrl, this.authorizedDomains);
    if (this.config.maxConcurrentSessions > this.safety.maxConcurrencyHardCap) {
      throw new Error(
        `maxConcurrentSessions (${this.config.maxConcurrentSessions}) exceeds hard cap (${this.safety.maxConcurrencyHardCap})`
      );
    }

    this.startedAt = Date.now();
    this.status = 'running';

    statements.insertTestRun.run({
      id: this.id,
      target_url: this.config.targetUrl,
      config_json: JSON.stringify(this.config),
      status: 'running',
      started_at: new Date(this.startedAt).toISOString(),
    });

    try {
      this.browser = await chromium.launch({
        headless: this.config.headless === true,
        args: this.config.headless === true ? [] : ['--window-size=1280,800'],
      });
    } catch (err) {
      if (this.config.headless !== true && /X server|DISPLAY/i.test(err.message)) {
        throw new Error(
          'Could not open a visible Chromium window - this usually means there is no ' +
          'display (e.g. running on a VPS/SSH session). Enable "headless" for this test, ' +
          'or install Xvfb if you specifically need a visible browser on a headless server.'
        );
      }
      throw err;
    }
    this.serverMonitor.start();

    this.tickTimer = setInterval(() => this._tick(), 1000);
    logger.info('Load test started', { id: this.id, targetUrl: this.config.targetUrl });

    return this.id;
  }

  async stop(reason = 'manual_stop') {
    if (this.status !== 'running') return;
    this.status = 'stopping';
    this.controller.abort();
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.serverMonitor.stop();

    // grace period for in-flight sessions to wind down
    await new Promise((r) => setTimeout(r, Math.min(5000, (this.config.cooldownSeconds || 5) * 1000)));

    if (this.browser) await this.browser.close().catch(() => {});

    this.status = reason === 'completed' ? 'completed' : 'stopped';
    statements.updateTestRunStatus.run({
      id: this.id,
      status: this.status,
      ended_at: new Date().toISOString(),
      stop_reason: reason,
    });

    this._broadcastStatus();
    logger.info('Load test stopped', { id: this.id, reason });
  }

  _elapsedSeconds() {
    return (Date.now() - this.startedAt) / 1000;
  }

  _rampTargetConcurrency() {
    const { rampUpSeconds, maxConcurrentSessions } = this.config;
    if (!rampUpSeconds || rampUpSeconds <= 0) return maxConcurrentSessions;
    const elapsed = this._elapsedSeconds();
    const fraction = Math.min(1, elapsed / rampUpSeconds);
    return Math.max(1, Math.ceil(fraction * maxConcurrentSessions));
  }

  async _tick() {
    if (this.status !== 'running') return;

    const elapsed = this._elapsedSeconds();
    if (elapsed >= this.config.testDurationSeconds || this.stats.sessionsStarted >= this.config.totalSessions) {
      if (this.stats.activeSessions === 0) {
        await this.stop('completed');
        return;
      }
      this._broadcastStatus();
      return;
    }

    if (this._safetyBreached()) {
      logger.warn('Safety threshold breached, stopping test', { id: this.id });
      await this.stop('safety_threshold_breached');
      return;
    }

    const targetConcurrency = this._rampTargetConcurrency();
    const canStartMore =
      this.stats.activeSessions < targetConcurrency && this.stats.sessionsStarted < this.config.totalSessions;

    if (canStartMore) {
      this._spawnSession();
    }

    this._broadcastStatus();
  }

  _safetyBreached() {
    const { pageVisits, pageVisitsFailed, responseSamples } = this.stats;
    if (pageVisits >= 5) {
      const errorRate = (pageVisitsFailed / pageVisits) * 100;
      if (errorRate > this.safety.maxErrorRatePercent) return true;
    }
    if (responseSamples.length >= 5) {
      const avg = responseSamples.reduce((a, b) => a + b, 0) / responseSamples.length;
      if (avg > this.safety.maxAvgResponseMs) return true;
    }
    return false;
  }

  _spawnSession() {
    const sessionId = crypto.randomUUID();
    this.stats.sessionsStarted += 1;
    this.stats.activeSessions += 1;

    // One Chromium (session) per keyword: cycle through the list in order,
    // repeating it if more sessions run than keywords were given.
    const keywordsList = this.config.keywordsList && this.config.keywordsList.length ? this.config.keywordsList : [''];
    const keyword = keywordsList[(this.stats.sessionsStarted - 1) % keywordsList.length];

    // Optional: cycle through configured backlink/third-party URLs the same
    // way, one per session - each session's extra "backlink" tab checks the
    // next one in the list.
    const backlinksList = this.config.backlinksList || [];
    const backlinkUrl = backlinksList.length
      ? backlinksList[(this.stats.sessionsStarted - 1) % backlinksList.length]
      : null;

    const sessionConfig = { ...this.config, searchQuery: keyword, backlinkUrl };
    logger.info('Session spawned', { sessionId, keyword: keyword || '(auto site: query)', backlinkUrl });

    statements.insertSession.run({
      id: sessionId,
      test_run_id: this.id,
      scenario: 'multi-tab', // this session opens one tab per route (direct + each search engine)
      status: 'running',
      started_at: new Date().toISOString(),
    });

    runSession({
      browser: this.browser,
      config: sessionConfig,
      authorizedDomains: this.authorizedDomains,
      searchEngines: this.searchEngines,
      signal: this.controller.signal,
      onPageVisit: (visit) => this._onPageVisit(sessionId, visit),
      onTabComplete: (result) => this._onTabComplete(result),
    })
      .then(() => {
        this.stats.sessionsCompleted += 1;
        statements.updateSession.run({
          id: sessionId,
          status: 'completed',
          ended_at: new Date().toISOString(),
          error: null,
        });
      })
      .catch((err) => {
        this.stats.sessionsFailed += 1;
        statements.updateSession.run({
          id: sessionId,
          status: 'failed',
          ended_at: new Date().toISOString(),
          error: err.message,
        });
        logger.error('Session failed', { sessionId, error: err.message });
      })
      .finally(() => {
        this.stats.activeSessions -= 1;
      });
  }

  _onTabComplete({ scenario, success, hitChallenge, linkFound }) {
    if (success && scenario in this.stats.scenarioCompleted) {
      this.stats.scenarioCompleted[scenario] += 1;
    }
    if (hitChallenge) this.stats.challengesHit += 1;
    if (scenario === 'backlink' && linkFound !== null && linkFound !== undefined) {
      this.stats.backlinksChecked += 1;
      if (!linkFound) this.stats.backlinksBroken += 1;
    }
  }

  _onPageVisit(sessionId, visit) {
    this.stats.pageVisits += 1;
    if (visit.success) this.stats.pageVisitsSuccess += 1;
    else this.stats.pageVisitsFailed += 1;
    if (typeof visit.navigation_ms === 'number') {
      this.stats.responseSamples.push(visit.navigation_ms);
      if (this.stats.responseSamples.length > 5000) this.stats.responseSamples.shift();
    }

    statements.insertPageVisit.run({
      session_id: sessionId,
      test_run_id: this.id,
      ...visit,
    });
  }

  _onServerMetric(sample) {
    this.stats.lastServerMetric = sample;
    statements.insertServerMetric.run({ test_run_id: this.id, ...sample });
  }

  getSnapshot() {
    const sorted = [...this.stats.responseSamples].sort((a, b) => a - b);
    const avg = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : null;
    return {
      id: this.id,
      status: this.status,
      targetUrl: this.config.targetUrl,
      elapsedSeconds: this.startedAt ? Math.round(this._elapsedSeconds()) : 0,
      sessionsStarted: this.stats.sessionsStarted,
      sessionsCompleted: this.stats.sessionsCompleted,
      sessionsFailed: this.stats.sessionsFailed,
      activeSessions: this.stats.activeSessions,
      scenarioCompleted: this.stats.scenarioCompleted,
      challengesHit: this.stats.challengesHit,
      backlinksChecked: this.stats.backlinksChecked,
      backlinksBroken: this.stats.backlinksBroken,
      pageVisits: this.stats.pageVisits,
      pageVisitsSuccess: this.stats.pageVisitsSuccess,
      pageVisitsFailed: this.stats.pageVisitsFailed,
      errorRatePercent: this.stats.pageVisits
        ? Number(((this.stats.pageVisitsFailed / this.stats.pageVisits) * 100).toFixed(2))
        : 0,
      avgResponseMs: avg ? Math.round(avg) : null,
      p95ResponseMs: percentile(sorted, 95),
      maxResponseMs: sorted.length ? sorted[sorted.length - 1] : null,
      requestsPerSecond: this.startedAt
        ? Number((this.stats.pageVisits / Math.max(1, this._elapsedSeconds())).toFixed(2))
        : 0,
      serverMetric: this.stats.lastServerMetric,
    };
  }

  _broadcastStatus() {
    this.broadcast({ type: 'test_update', data: this.getSnapshot() });
  }
}

module.exports = { LoadTestEngine };
