'use strict';

const crypto = require('crypto');

function safeEqual(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Returns a checker for the Authorization header of either a regular HTTP
 * request or a WebSocket upgrade request (both carry the same header), so
 * the dashboard's HTTP routes and its /ws live-stats channel can share one
 * set of credentials instead of only the HTTP side being protected.
 */
function createAuthChecker(username, password) {
  return function isAuthorized(req) {
    const header = (req.headers && req.headers.authorization) || '';
    const [scheme, encoded] = header.split(' ');
    if (scheme !== 'Basic' || !encoded) return false;
    const [user, pass] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
    return !!user && !!pass && safeEqual(user, username) && safeEqual(pass, password);
  };
}

module.exports = { createAuthChecker };
