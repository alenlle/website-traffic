'use strict';

const logger = require('../utils/logger');
const { detectAntiBotChallenge, findResultLink, safeFallbackGoto, clickAndFollow } = require('./searchEngineEntry');

// Common ways a real site marks its popup/overlay close button (cookie
// consent banners, newsletter signup modals, etc). This is ordinary visitor
// behaviour - any real person closes these before reading a page - not an
// anti-bot bypass, which is a different thing this tool never does.
const OVERLAY_CLOSE_SELECTORS = [
  '[aria-label="Close"]',
  '[aria-label="close"]',
  '[aria-label*="Close" i]',
  '[title*="close" i]',
  'button.close',
  '.modal-close',
  '.popup-close',
  '.close-button',
  '.close-btn',
  '.close-icon',
  '#onetrust-close-btn-container button',
  '.cc-dismiss',
  '.cookie-close',
];
// Unicode close-symbol glyphs only (×, ✕, ✖, ✗) - never the letter "X",
// which would risk clicking something unrelated that happens to say "X".
const OVERLAY_CLOSE_SYMBOLS = ['×', '✕', '✖', '✗'];

/**
 * Tries once to find and click a visible popup/overlay close button.
 * Returns true if it found and clicked one.
 */
async function dismissOverlay(page) {
  for (const selector of OVERLAY_CLOSE_SELECTORS) {
    const handle = await page.$(selector).catch(() => null);
    if (handle && (await handle.isVisible().catch(() => false))) {
      await handle.click({ timeout: 3000 }).catch(() => {});
      return true;
    }
  }
  for (const symbol of OVERLAY_CLOSE_SYMBOLS) {
    const handle = await page.$(`text="${symbol}"`).catch(() => null);
    if (handle && (await handle.isVisible().catch(() => false))) {
      await handle.click({ timeout: 3000 }).catch(() => {});
      return true;
    }
  }
  return false;
}

/**
 * Dismisses up to a couple of stacked popups/overlays (e.g. a cookie banner
 * then a newsletter modal) before the page is read for a result link -
 * otherwise an overlay sitting on top can hide the real link underneath it
 * from `findResultLink`'s visibility check.
 */
async function dismissOverlays(page, backlinkUrl) {
  for (let i = 0; i < 2; i += 1) {
    const dismissed = await dismissOverlay(page);
    if (!dismissed) break;
    logger.info('Dismissed a popup/overlay on backlink page', { backlinkUrl });
    await page.waitForTimeout(500);
  }
}

/**
 * Opens a third-party page you supply (a backlink/listing page where your
 * site is supposedly linked), looks for a link to your target domain on it,
 * and clicks it - the same real click-through used for search-engine tabs,
 * just starting from a specific page instead of a search query.
 *
 * This doubles as a link-health check: `linkFound: false` means your site's
 * link could not be located on that page right now (it may be broken,
 * removed, or changed) - that's reported, not hidden, by recording a
 * page-visit row for the backlink URL itself (see sessionRunner.js), so
 * exporting the report shows exactly which backlink URLs failed.
 *
 * Never retries, never paginates the backlink site, and if it serves a
 * CAPTCHA/anti-bot challenge this only ever detects and skips past it -
 * never solves or bypasses it (same rule as the search-engine tabs).
 */
async function enterViaBacklink(page, backlinkUrl, targetUrl, authorizedDomains, assertAuthorizedUrl) {
  try {
    await page.goto(backlinkUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (err) {
    logger.warn('Backlink page unreachable, falling back to direct navigation', {
      backlinkUrl,
      error: err.message,
    });
    await safeFallbackGoto(page, targetUrl);
    return { entered: true, via: 'backlink-unreachable', linkFound: false };
  }
  await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
  await dismissOverlays(page, backlinkUrl);

  const challengeReason = await detectAntiBotChallenge(page);
  if (challengeReason) {
    logger.warn('Backlink page served an anti-bot challenge, skipping (not solving/bypassing it)', {
      backlinkUrl,
      reason: challengeReason,
    });
    await safeFallbackGoto(page, targetUrl, backlinkUrl);
    return { entered: true, via: 'challenge-fallback', linkFound: false };
  }

  const targetHost = new URL(targetUrl).hostname.toLowerCase();
  const resultLink = await findResultLink(page, targetHost);

  if (!resultLink) {
    logger.warn("Your site's link was not found on this backlink page - it may be broken or removed", {
      backlinkUrl,
      targetUrl,
    });
    await safeFallbackGoto(page, targetUrl, backlinkUrl);
    return { entered: true, via: 'link-not-found', linkFound: false };
  }

  // No pre-click domain check on the raw href here: findResultLink already
  // guarantees it points at (or, via a redirector like Facebook's l.php or
  // Google's /url?q=, decodes to) the target host. The authoritative check
  // is assertAuthorizedUrl() below, on the page's actual URL once the click
  // (and any redirect chain) has settled, same as every other navigation in
  // this tool.
  const pageBeforeClick = page.url();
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
      // Backlink/directory pages commonly open outbound links in a new tab
      // (target="_blank") - the original tab never moved, so bring it to
      // the confirmed destination too, referer intact.
      await safeFallbackGoto(page, clickResult.landedUrl, pageBeforeClick);
    }
    assertAuthorizedUrl(page.url(), authorizedDomains);
    return { entered: true, via: clickResult.viaNewTab ? 'backlink-click-newtab' : 'backlink-click', linkFound: true };
  }

  logger.warn("Clicking your site's link on the backlink page didn't land on your site, falling back", {
    backlinkUrl,
    landedUrl: clickResult.landedUrl,
  });
  await safeFallbackGoto(page, targetUrl, pageBeforeClick);
  return { entered: true, via: 'click-fallback', linkFound: true };
}

module.exports = { enterViaBacklink };
