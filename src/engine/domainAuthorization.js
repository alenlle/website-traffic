'use strict';

/**
 * Guards the whole tool from ever targeting a domain the operator hasn't
 * explicitly whitelisted via AUTHORIZED_DOMAINS. This check runs before any
 * navigation and again on every redirect/internal-link visit.
 */
function parseAuthorizedDomains(raw) {
  return (raw || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isAuthorizedHost(hostname, authorizedDomains) {
  if (!hostname) return false;
  return authorizedDomains.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
}

function assertAuthorizedUrl(url, authorizedDomains) {
  const hostname = hostnameOf(url);
  if (!isAuthorizedHost(hostname, authorizedDomains)) {
    throw new Error(
      `Blocked: "${url}" is not in AUTHORIZED_DOMAINS. Add it to your .env before testing.`
    );
  }
  return hostname;
}

module.exports = {
  parseAuthorizedDomains,
  hostnameOf,
  isAuthorizedHost,
  assertAuthorizedUrl,
};
