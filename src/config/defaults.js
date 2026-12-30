'use strict';

require('dotenv').config();
const { parseAuthorizedDomains } = require('../engine/domainAuthorization');

const env = process.env;

module.exports = {
  port: Number(env.PORT) || 4000,
  // Bind to localhost when putting Nginx (or another reverse proxy) in front
  // of this on a public server - keeps the app itself unreachable directly.
  host: env.HOST || '0.0.0.0',
  dbPath: env.DB_PATH || './data/loadtest.db',
  authorizedDomains: parseAuthorizedDomains(env.AUTHORIZED_DOMAINS),

  serverAgentUrl: env.SERVER_AGENT_URL || null,
  serverAgentToken: env.SERVER_AGENT_TOKEN || null,

  // HTTP Basic Auth for the dashboard + API. Unset locally is fine; set both
  // before exposing this on a public VPS, or anyone who finds the URL can
  // start/stop tests against your authorized domain.
  dashboardAuth: {
    username: env.DASHBOARD_USERNAME || null,
    password: env.DASHBOARD_PASSWORD || null,
  },

  safety: {
    maxErrorRatePercent: Number(env.MAX_ERROR_RATE_PERCENT) || 25,
    maxAvgResponseMs: Number(env.MAX_AVG_RESPONSE_MS) || 15000,
    maxConcurrencyHardCap: Number(env.MAX_CONCURRENCY_HARD_CAP) || 200,
  },

  // Defaults a client can override per test run (see routes/api.js validation).
  // Every session (= one Chromium) always opens one "direct" tab plus one tab
  // per enabled search engine (edit src/config/searchEngines.json to
  // add/remove engines). One session is spawned per keyword in
  // searchKeywords (one per line), cycling through the list if more
  // sessions run than keywords given.
  testDefaults: {
    // Hardcoded for this site (freelancersdev.com) so the dashboard form
    // comes pre-filled and nothing needs retyping on every run - these are
    // fixed, known-good values for this specific domain, not generic
    // placeholders. Still editable on the dashboard if ever needed.
    targetUrl: 'https://freelancersdev.com',
    searchKeywords: '', // one keyword/site: query per line; blank line = auto "site:<your-domain>"
    backlinkUrls: [
      'https://www.linkedin.com/company/freelancersdev',
      'https://freelancersdev.godaddysites.com/',
      'https://www.ambitionbox.com/overview/freelancersdev-overview',
      'https://www.facebook.com/freelancersdev1/',
      'https://freelancersdev.webnode.page/',
      'https://sites.google.com/view/seo-expert-new-york',
      'https://hirewordpressdeveloperusa.weebly.com/',
    ].join('\n'),
    totalSessions: 10,
    maxConcurrentSessions: 5,
    rampUpSeconds: 30,
    scrollDurationSeconds: 10,
    pagesPerSession: 3,
    delayBetweenActionsMs: 1000,
    testDurationSeconds: 300,
    cooldownSeconds: 15,
    browserType: 'chromium',
    headless: false, // false = Chromium window is visible on screen while the test runs
  },
};
