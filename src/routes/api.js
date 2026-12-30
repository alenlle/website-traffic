'use strict';

const express = require('express');
const config = require('../config/defaults');
const { LoadTestEngine } = require('../engine/loadTestEngine');
const { assertAuthorizedUrl } = require('../engine/domainAuthorization');
const { getEnabledSearchEngines } = require('../config/searchEngines');
const { statements } = require('../db/database');
const { exportJson, exportCsv, exportPdf, buildReportData } = require('../reports/reportGenerator');
const { parseKeywords, parseBacklinks } = require('../utils/parseInput');
const logger = require('../utils/logger');

function createApiRouter({ broadcast }) {
  const router = express.Router();
  let activeEngine = null;

  router.get('/config', (req, res) => {
    let searchEngines = [];
    let searchEnginesError = null;
    try {
      searchEngines = getEnabledSearchEngines();
    } catch (err) {
      searchEnginesError = err.message;
    }

    res.json({
      authorizedDomains: config.authorizedDomains,
      testDefaults: config.testDefaults,
      safety: config.safety,
      serverAgentConfigured: !!config.serverAgentUrl,
      searchEngines: searchEngines.map((e) => e.name),
      searchEnginesError,
    });
  });

  router.post('/tests/start', async (req, res) => {
    if (activeEngine && activeEngine.status === 'running') {
      return res.status(409).json({ error: 'A test is already running. Stop it before starting another.' });
    }

    const body = req.body || {};
    const testConfig = { ...config.testDefaults, ...body };
    testConfig.keywordsList = parseKeywords(testConfig.searchKeywords);
    testConfig.backlinksList = parseBacklinks(testConfig.backlinkUrls);

    try {
      assertAuthorizedUrl(testConfig.targetUrl, config.authorizedDomains);
    } catch (err) {
      return res.status(403).json({ error: err.message });
    }

    if (testConfig.maxConcurrentSessions > config.safety.maxConcurrencyHardCap) {
      return res.status(400).json({
        error: `maxConcurrentSessions exceeds hard cap of ${config.safety.maxConcurrencyHardCap}`,
      });
    }

    let searchEngines;
    try {
      searchEngines = getEnabledSearchEngines();
    } catch (err) {
      return res.status(500).json({ error: `Could not read search engines config: ${err.message}` });
    }

    activeEngine = new LoadTestEngine({
      config: testConfig,
      authorizedDomains: config.authorizedDomains,
      safety: config.safety,
      serverAgentUrl: config.serverAgentUrl,
      serverAgentToken: config.serverAgentToken,
      searchEngines,
      broadcast,
    });

    try {
      const id = await activeEngine.start();
      res.json({ testRunId: id, status: 'running' });
    } catch (err) {
      logger.error('Failed to start test', { error: err.message });
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/tests/stop', async (req, res) => {
    if (!activeEngine || activeEngine.status !== 'running') {
      return res.status(400).json({ error: 'No test is currently running' });
    }
    await activeEngine.stop('manual_stop');
    res.json({ status: activeEngine.status });
  });

  router.get('/tests/active', (req, res) => {
    if (!activeEngine) return res.json({ active: false });
    res.json({ active: true, snapshot: activeEngine.getSnapshot() });
  });

  router.get('/tests', (req, res) => {
    const limit = Number(req.query.limit) || 20;
    res.json(statements.listTestRuns.all(limit));
  });

  router.get('/tests/:id/report', (req, res) => {
    try {
      res.json(buildReportData(req.params.id));
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  router.get('/tests/:id/export/:format', async (req, res) => {
    const { id, format } = req.params;
    try {
      let filePath;
      if (format === 'json') filePath = exportJson(id);
      else if (format === 'csv') filePath = exportCsv(id);
      else if (format === 'pdf') filePath = await exportPdf(id);
      else return res.status(400).json({ error: 'format must be json, csv, or pdf' });
      res.download(filePath);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  return router;
}

module.exports = { createApiRouter };
