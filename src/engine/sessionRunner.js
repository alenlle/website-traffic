'use strict';

const { collectNavigationTiming, attachErrorTracking } = require('./metricsCollector');
const { enterViaSearchEngine } = require('./searchEngineEntry');
const { enterViaBacklink } = require('./backlinkEntry');
const { assertAuthorizedUrl } = require('./domainAuthorization');
const logger = require('../utils/logger');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function gradualScroll(page, totalMs) {
  if (totalMs <= 0) return;
  const steps = Math.max(4, Math.floor(totalMs / 500));
  const stepDelay = totalMs / steps;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, 300).catch(() => {});
    await sleep(stepDelay);
  }
  // scroll back up
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, -300).catch(() => {});
    await sleep(stepDelay / 2);
  }
}

async function discoverNavLinks(page, authorizedDomains) {
  const hrefs = await page
    .$$eval('header a[href], footer a[href], nav a[href]', (as) => as.map((a) => a.href))
    .catch(() => []);
  const seen = new Set();
  const internal = [];
  for (const href of hrefs) {
    try {
      const url = new URL(href);
      const host = url.hostname.toLowerCase();
      const isAuthorized = authorizedDomains.some((d) => host === d || host.endsWith(`.${d}`));
      if (isAuthorized && !seen.has(url.href) && !url.href.includes('#')) {
        seen.add(url.href);
        internal.push(url.href);
      }
    } catch {
      /* skip malformed hrefs */
    }
  }
  return internal;
}

async function visitPage(page, url, onPageVisit) {
  const tracker = attachErrorTracking(page);
  const startedAt = Date.now();
  let httpStatus = null;
  let success = false;
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
    httpStatus = response ? response.status() : null;
    success = !!response && response.status() < 400;
  } catch (err) {
    logger.warn(`Navigation failed: ${url}`, { error: err.message });
  }
  const navTiming = await collectNavigationTiming(page);
  const { failedRequests, jsErrors } = tracker.getCounts();
  tracker.dispose();

  onPageVisit({
    url,
    http_status: httpStatus,
    success: success ? 1 : 0,
    dns_ms: navTiming?.dnsMs ?? null,
    connect_ms: navTiming?.connectMs ?? null,
    ttfb_ms: navTiming?.ttfbMs ?? null,
    dom_content_loaded_ms: navTiming?.domContentLoadedMs ?? null,
    full_load_ms: navTiming?.fullLoadMs ?? null,
    navigation_ms: navTiming?.navigationMs ?? Date.now() - startedAt,
    js_errors: jsErrors,
    failed_requests: failedRequests,
    visited_at: new Date().toISOString(),
  });

  return success;
}

/**
 * Runs one tab's worth of browsing: get onto the target site (directly, via
 * a search-engine entry, or via a backlink page), scroll, then visit a few
 * internal pages. Used for the "direct" tab, each configured search-engine
 * tab, and the optional backlink tab.
 */
async function runTab({ page, scenario, engine, backlinkUrl, config, authorizedDomains, onPageVisit, signal }) {
  const taggedVisit = (visit) => onPageVisit({ ...visit, scenario });
  let hitChallenge = false;
  let linkFound = null; // only meaningful for the backlink scenario

  if (engine) {
    const searchQuery = config.searchQuery || `site:${new URL(config.targetUrl).hostname}`;
    const entry = await enterViaSearchEngine(page, engine, searchQuery, config.targetUrl, authorizedDomains, assertAuthorizedUrl);
    hitChallenge = entry.via === 'challenge-fallback';
    const landingTiming = await collectNavigationTiming(page);
    taggedVisit({
      url: page.url(),
      http_status: 200,
      success: 1,
      dns_ms: landingTiming?.dnsMs ?? null,
      connect_ms: landingTiming?.connectMs ?? null,
      ttfb_ms: landingTiming?.ttfbMs ?? null,
      dom_content_loaded_ms: landingTiming?.domContentLoadedMs ?? null,
      full_load_ms: landingTiming?.fullLoadMs ?? null,
      navigation_ms: landingTiming?.navigationMs ?? null,
      js_errors: 0,
      failed_requests: 0,
      visited_at: new Date().toISOString(),
    });
  } else if (backlinkUrl) {
    const entry = await enterViaBacklink(page, backlinkUrl, config.targetUrl, authorizedDomains, assertAuthorizedUrl);
    hitChallenge = entry.via === 'challenge-fallback';
    linkFound = entry.linkFound;
    // The link-health signal itself: one row per backlink URL, tagged
    // "backlink_check" (distinct from "backlink", which is the page_visit
    // for the landing page it led to) so the exported report can tell the
    // two apart reliably even when the backlink page happens to share a
    // domain with the target. success = the link was actually found there.
    onPageVisit({
      url: backlinkUrl,
      scenario: 'backlink_check',
      http_status: null,
      success: linkFound ? 1 : 0,
      dns_ms: null,
      connect_ms: null,
      ttfb_ms: null,
      dom_content_loaded_ms: null,
      full_load_ms: null,
      navigation_ms: null,
      js_errors: 0,
      failed_requests: 0,
      visited_at: new Date().toISOString(),
    });
    const landingTiming = await collectNavigationTiming(page);
    taggedVisit({
      url: page.url(),
      http_status: 200,
      success: 1,
      dns_ms: landingTiming?.dnsMs ?? null,
      connect_ms: landingTiming?.connectMs ?? null,
      ttfb_ms: landingTiming?.ttfbMs ?? null,
      dom_content_loaded_ms: landingTiming?.domContentLoadedMs ?? null,
      full_load_ms: landingTiming?.fullLoadMs ?? null,
      navigation_ms: landingTiming?.navigationMs ?? null,
      js_errors: 0,
      failed_requests: 0,
      visited_at: new Date().toISOString(),
    });
  } else {
    await visitPage(page, config.targetUrl, taggedVisit);
  }

  if (signal.aborted) return { hitChallenge, linkFound };

  await gradualScroll(page, (config.scrollDurationSeconds || 0) * 1000);

  const internalLinks = await discoverNavLinks(page, authorizedDomains);
  const pagesToVisit = internalLinks
    .filter((href) => href !== page.url())
    .slice(0, Math.max(0, (config.pagesPerSession || 1) - 1));

  for (const link of pagesToVisit) {
    if (signal.aborted) break;
    await sleep(config.delayBetweenActionsMs || 0);
    const ok = await visitPage(page, link, taggedVisit);
    if (ok) {
      await gradualScroll(page, Math.min(config.scrollDurationSeconds || 0, 8) * 1000);
    }
  }

  return { hitChallenge, linkFound };
}

/**
 * Runs one simulated visitor session: a single browser context (one
 * Chromium "visitor") that opens one tab per entry route at the same time -
 * one tab goes straight to the site, one more tab per enabled search engine
 * (from src/config/searchEngines.json) searching the configured
 * keywords/site: query, and - if a backlink URL was given for this session -
 * one tab that opens that third-party page and clicks through to the
 * target domain if it's still linked there. Never clicks the same link
 * twice, never submits forms, never logs in or purchases anything.
 */
async function runSession({ browser, config, authorizedDomains, searchEngines, onPageVisit, onTabComplete, signal }) {
  const context = await browser.newContext();

  try {
    assertAuthorizedUrl(config.targetUrl, authorizedDomains);

    const tabs = [{ scenario: 'direct', engine: null }, ...searchEngines.map((e) => ({ scenario: e.name, engine: e }))];
    if (config.backlinkUrl) tabs.push({ scenario: 'backlink', engine: null, backlinkUrl: config.backlinkUrl });

    await Promise.all(
      tabs.map(async (tab) => {
        const page = await context.newPage();
        try {
          const result = await runTab({
            page,
            scenario: tab.scenario,
            engine: tab.engine,
            backlinkUrl: tab.backlinkUrl,
            config,
            authorizedDomains,
            onPageVisit,
            signal,
          });
          onTabComplete({
            scenario: tab.scenario,
            success: true,
            hitChallenge: !!result?.hitChallenge,
            linkFound: result?.linkFound,
          });
        } catch (err) {
          logger.error(`Tab failed (${tab.scenario})`, { error: err.message });
          onTabComplete({ scenario: tab.scenario, success: false, error: err.message });
        } finally {
          await page.close().catch(() => {});
        }
      })
    );
  } finally {
    await context.close().catch(() => {});
  }
}

module.exports = { runSession, runTab, gradualScroll, discoverNavLinks, visitPage };
