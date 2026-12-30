'use strict';

/**
 * Pulls browser-native Navigation Timing (Level 2) data out of the page after
 * a navigation settles. Values are left null when the browser didn't record
 * them (e.g. cross-origin redirects without Timing-Allow-Origin).
 */
async function collectNavigationTiming(page) {
  try {
    return await page.evaluate(() => {
      const [nav] = performance.getEntriesByType('navigation');
      if (!nav) return null;
      return {
        dnsMs: nav.domainLookupEnd - nav.domainLookupStart,
        connectMs: nav.connectEnd - nav.connectStart,
        ttfbMs: nav.responseStart - nav.requestStart,
        domContentLoadedMs: nav.domContentLoadedEventEnd - nav.startTime,
        fullLoadMs: nav.loadEventEnd - nav.startTime,
        navigationMs: nav.responseEnd - nav.startTime,
      };
    });
  } catch {
    return null;
  }
}

/**
 * Attaches listeners for failed network requests and uncaught JS errors on a
 * page/context so counts can be tallied per page-visit. Returns a handle with
 * getCounts()/reset() and a dispose() to remove listeners.
 */
function attachErrorTracking(page) {
  let failedRequests = 0;
  let jsErrors = 0;

  const onRequestFailed = () => {
    failedRequests += 1;
  };
  const onPageError = () => {
    jsErrors += 1;
  };
  const onResponse = (response) => {
    if (response.status() >= 400) failedRequests += 1;
  };

  page.on('requestfailed', onRequestFailed);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);

  return {
    getCounts: () => ({ failedRequests, jsErrors }),
    reset: () => {
      failedRequests = 0;
      jsErrors = 0;
    },
    dispose: () => {
      page.off('requestfailed', onRequestFailed);
      page.off('pageerror', onPageError);
      page.off('response', onResponse);
    },
  };
}

module.exports = { collectNavigationTiming, attachErrorTracking };
