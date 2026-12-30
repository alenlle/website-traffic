'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  parseAuthorizedDomains,
  isAuthorizedHost,
  assertAuthorizedUrl,
} = require('../src/engine/domainAuthorization');

test('parseAuthorizedDomains splits and lowercases', () => {
  const domains = parseAuthorizedDomains('Example.com, shop.Example.com');
  assert.deepStrictEqual(domains, ['example.com', 'shop.example.com']);
});

test('isAuthorizedHost accepts exact and subdomains', () => {
  const domains = ['example.com'];
  assert.strictEqual(isAuthorizedHost('example.com', domains), true);
  assert.strictEqual(isAuthorizedHost('www.example.com', domains), true);
  assert.strictEqual(isAuthorizedHost('evil.com', domains), false);
});

test('assertAuthorizedUrl throws for unauthorized domains', () => {
  const domains = ['example.com'];
  assert.doesNotThrow(() => assertAuthorizedUrl('https://example.com/page', domains));
  assert.throws(() => assertAuthorizedUrl('https://evil.com', domains));
});
