'use strict';

const logger = require('./logger');

// One line = one keyword/site: query. A blank line (or no input at all)
// becomes '' - sessionRunner then auto-uses "site:<your-domain>" for that slot.
function parseKeywords(raw) {
  const list = String(raw || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : [''];
}

// One line = one backlink/third-party page URL to check for a link to your
// site and click through from. Blank input disables the feature entirely
// (no extra tab added per session). Invalid lines are skipped with a log
// line rather than failing the whole test.
function parseBacklinks(raw) {
  return String(raw || '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((url) => {
      try {
        new URL(url);
        return true;
      } catch {
        logger.warn(`Skipping invalid backlink URL: ${url}`);
        return false;
      }
    });
}

module.exports = { parseKeywords, parseBacklinks };
