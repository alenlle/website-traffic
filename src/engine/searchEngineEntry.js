'use strict';

const logger = require('../utils/logger');

// Text/markup that shows up when a search engine serves an anti-bot
// challenge instead of real results. Used only to DETECT and skip past it -
// never to solve or click through it (that would be bypassing anti-bot
// protection, which this tool must never do).
const CHALLENGE_TEXT_SIGNALS = [
  'unusual traffic',
  'verify you are human',
  "confirm you're not a robot",
  'solve this puzzle',
  'press and hold',
  "let us know you're not a robot",
  'are you a robot',
];
const CHALLENGE_IFRAME_SIGNALS = ['recaptcha', 'hcaptcha', 'arkoselabs', 'funcaptcha', 'perimeterx', 'challenge'];

async function detectAntiBotChallenge(page) {
  try {
    const [bodyText, iframeSrcs] = await Promise.all([
      page.evaluate(() => document.body.innerText.slice(0, 2000).toLowerCase()).catch(() => ''),
      page.$$eval('iframe', (els) => els.map((e) => e.src || '')).catch(() => []),
    ]);
    const textHit = CHALLENGE_TEXT_SIGNALS.find((s) => bodyText.includes(s));
    if (textHit) return `page text matched "${textHit}"`;
    const iframeHit = iframeSrcs.find((src) => CHALLENGE_IFRAME_SIGNALS.some((sig) => src.toLowerCase().includes(sig)));
    if (iframeHit) return `challenge iframe detected (${iframeHit})`;
    return null;
  } catch {
    return null;
  }
}

/**
 * Types the query and submits. Bing specifically needs Enter pressed twice -
 * confirmed by testing: the first Enter doesn't submit the form (it can even
 * leave a stray newline in the box), only the second one does. Flag that
 * engine with "doubleEnter": true in searchEngines.json; other engines keep
 * the normal single-Enter submit.
 */
async function submitSearch(page, engine, searchQuery) {
  await page.fill(engine.box, searchQuery);
  if (engine.doubleEnter) {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    await page.fill(engine.box, searchQuery); // re-fill: clears any stray newline the first Enter inserted
  }
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: 15000 }).catch(() => {}),
    page.keyboard.press('Enter'),
  ]);
}

/**
 * Navigates to the fallback URL, tolerating the race where the search engine
 * fires its own trailing client-side redirect (Bing does this after
 * "load") at the same moment we navigate away - that only interrupts our
 * goto(), it doesn't mean the browser failed to get anywhere.
 *
 * `referer` is set to the search engine's results-page URL so the landing
 * site's analytics still attributes this visit to that search engine (organic
 * search), even though no result link was actually clicked this time. Without
 * it the visit would show up as "direct" traffic, indistinguishable from the
 * session's own dedicated direct tab - which defeats the point of having a
 * separate search-engine tab at all.
 */
async function safeFallbackGoto(page, targetUrl, referer) {
  const opts = { waitUntil: 'domcontentloaded', timeout: 30000, referer };
  // A few attempts, not just one retry: a page that just failed to load
  // somewhere else (e.g. a backlink site returning a network-level error)
  // can leave a stray pending navigation that collides with this goto more
  // than once in a row - confirmed by testing against a real backlink that
  // failed with ERR_HTTP2_PROTOCOL_ERROR and then raced our fallback twice.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto(targetUrl, opts);
      return;
    } catch (err) {
      if (!/interrupted by another navigation/.test(err.message)) throw err;
      await page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {});
      if (page.url() === targetUrl) return;
    }
  }
}

/**
 * Clicks a result/backlink element like a real visitor and reports where it
 * actually landed - including the common case where the link opens in a
 * new tab (`target="_blank"`, common on directory/backlink pages). A new
 * tab is a separate Playwright Page on the same browser context, which
 * `page.waitForNavigation()` on the *original* page can never observe, so
 * without handling it explicitly, every target="_blank" link would time out
 * after 15s and look like a failed click even though it worked fine.
 *
 * Confirmed this is a real, not theoretical, case: testing against a real
 * backlink page (a GoDaddy Sites page linking out to a client's site) hit
 * exactly this - the link was found, the click fired, but it opened a new
 * tab that the old same-page-only wait never saw.
 */
async function clickAndFollow(page, resultLink) {
  const context = page.context();
  const pageBefore = page.url();

  const popupPromise = new Promise((resolve) => context.once('page', resolve));
  const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).then(() => null).catch(() => null);
  const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(null), 15000));

  await resultLink.click({ timeout: 5000 }).catch(() => {});

  const popup = await Promise.race([popupPromise, navPromise, timeoutPromise]);

  if (popup && typeof popup.url === 'function') {
    // Some redirectors (Facebook's l.php, Google's /url?q=...) open in this
    // new tab, finish their OWN "load" almost instantly, then do a trailing
    // client-side redirect to the real destination a moment later -
    // 'networkidle' naturally covers that second hop, where
    // 'domcontentloaded'/'load' would catch only the redirector page.
    await popup.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
    const landedUrl = popup.url();
    await popup.close().catch(() => {});
    return { landedUrl, viaNewTab: true };
  }

  return { landedUrl: page.url(), viaNewTab: false, navigated: page.url() !== pageBefore };
}

/**
 * True if href points at the target domain directly, OR wraps it inside a
 * platform redirector/link-shim - e.g. Facebook's
 * `l.facebook.com/l.php?u=https%3A%2F%2Fyoursite.com%2F...` or Google Sites'
 * `google.com/url?q=https%3A%2F%2Fyoursite.com%2F...`. Confirmed this is a
 * real, common case by testing against a real Facebook page and a real
 * Google Sites page, both of which genuinely link out this way - without
 * this check those links look identical to "not found" even though the
 * link is right there, just wrapped.
 */
function hrefMatchesTarget(href, pageUrl, targetHost) {
  let resolved;
  try {
    resolved = new URL(href, pageUrl);
  } catch {
    return false;
  }
  if (resolved.hostname.toLowerCase().includes(targetHost)) return true;
  try {
    return decodeURIComponent(resolved.href).toLowerCase().includes(targetHost);
  } catch {
    return resolved.href.toLowerCase().includes(targetHost);
  }
}

/**
 * Finds a visible, clickable result link pointing at the target domain
 * (homepage, a service page, any path - whatever the search engine ranked),
 * including one wrapped in a redirector/link-shim (see hrefMatchesTarget).
 * Returns the ElementHandle itself, not just its href, so the caller can
 * actually click it like a real visitor instead of jumping straight there.
 */
async function findResultLink(page, targetHost) {
  const anchors = await page.$$('a[href]').catch(() => []);
  for (const handle of anchors) {
    const href = await handle.getAttribute('href').catch(() => null);
    if (!href) continue;
    if (!hrefMatchesTarget(href, page.url(), targetHost)) continue;
    const visible = await handle.isVisible().catch(() => false);
    if (!visible) continue;
    return handle;
  }
  return null;
}

/**
 * Performs a single, human-paced search on the given engine ({name, url, box}
 * from src/config/searchEngines.json) and, if the target domain shows up in
 * the results (homepage, a service page, whatever), CLICKS that result link
 * so the site is genuinely opened via the search engine - not jumped to with
 * a raw navigation. This is a one-shot lookup, not a ranking check: it never
 * retries the query, never paginates, and if the engine serves an anti-bot
 * challenge instead of results it is only ever detected and skipped past -
 * never solved or clicked through. Any failure along the way falls back to a
 * direct navigation so the tab still completes its task.
 */
async function enterViaSearchEngine(page, engine, searchQuery, targetUrl, authorizedDomains, assertAuthorizedUrl) {
  await page.goto(engine.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector(engine.box, { timeout: 10000 });
  await submitSearch(page, engine, searchQuery);
  // Give any trailing client-side redirects a moment to settle before reading the DOM.
  await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});

  const challengeReason = await detectAntiBotChallenge(page);
  if (challengeReason) {
    logger.warn(`${engine.name}: anti-bot challenge detected, skipping results (not solving/bypassing it)`, {
      reason: challengeReason,
    });
    await safeFallbackGoto(page, targetUrl, page.url());
    return { entered: true, via: 'challenge-fallback' };
  }

  const targetHost = new URL(targetUrl).hostname.toLowerCase();
  const resultLink = await findResultLink(page, targetHost);

  if (resultLink) {
    // No pre-click domain check on the raw href here: findResultLink already
    // guarantees it points at (or, via a redirector like Facebook's l.php or
    // Google's /url?q=, decodes to) the target host - that's what makes it
    // safe to click. The authoritative check is assertAuthorizedUrl() below,
    // on the page's actual URL once the click (and any redirect chain) has
    // settled, same as every other navigation in this tool.
    const searchUrlBefore = page.url();
    const clickResult = await clickAndFollow(page, resultLink);
    const landedMatchesTarget = (() => {
      try {
        return new URL(clickResult.landedUrl).hostname.toLowerCase().includes(targetHost);
      } catch {
        return false;
      }
    })();

    if (landedMatchesTarget && (clickResult.viaNewTab || clickResult.navigated)) {
      if (clickResult.viaNewTab) {
        // The original tab never moved (the click opened a separate tab) -
        // bring it to the confirmed destination too, referer intact, so the
        // rest of this tab's flow (scrolling, internal pages) runs on it.
        await safeFallbackGoto(page, clickResult.landedUrl, searchUrlBefore);
      }
      assertAuthorizedUrl(page.url(), authorizedDomains);
      return { entered: true, via: clickResult.viaNewTab ? 'search-result-click-newtab' : 'search-result-click' };
    }

    logger.warn(`${engine.name}: clicking the result link didn't land on the target site, falling back`, {
      landedUrl: clickResult.landedUrl,
    });
    await safeFallbackGoto(page, targetUrl, searchUrlBefore);
    return { entered: true, via: 'click-fallback' };
  }

  logger.warn(`${engine.name}: target not found in results, falling back to direct navigation`, { targetUrl });
  await safeFallbackGoto(page, targetUrl, page.url());
  return { entered: true, via: 'direct-fallback' };
}

module.exports = { enterViaSearchEngine, detectAntiBotChallenge, findResultLink, safeFallbackGoto, clickAndFollow };
