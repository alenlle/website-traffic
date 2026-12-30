'use strict';

const fs = require('fs');
const path = require('path');

const filePath = path.join(__dirname, 'searchEngines.json');

/**
 * Add/remove/edit search engines in searchEngines.json next to this file -
 * no code changes or server restart needed, this is re-read fresh on every
 * test start. Each entry needs: name, enabled, url, box (a CSS selector for
 * the search input - most engines use name="q", some use other box names).
 */
function loadSearchEngines() {
  const raw = fs.readFileSync(filePath, 'utf8');
  const engines = JSON.parse(raw);
  if (!Array.isArray(engines)) throw new Error('searchEngines.json must be a JSON array');
  return engines;
}

function getEnabledSearchEngines() {
  return loadSearchEngines().filter((e) => e.enabled && e.name && e.url && e.box);
}

module.exports = { loadSearchEngines, getEnabledSearchEngines, filePath };
