'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseKeywords, parseBacklinks } = require('../src/utils/parseInput');

test('parseKeywords splits lines and trims, defaulting to [""]', () => {
  assert.deepStrictEqual(parseKeywords('one\n two \n\nthree'), ['one', 'two', 'three']);
  assert.deepStrictEqual(parseKeywords(''), ['']);
  assert.deepStrictEqual(parseKeywords(null), ['']);
});

test('parseBacklinks keeps only valid URLs', () => {
  const input = 'https://example.com/a\nnot-a-url\nhttps://example.com/b\n';
  assert.deepStrictEqual(parseBacklinks(input), ['https://example.com/a', 'https://example.com/b']);
  assert.deepStrictEqual(parseBacklinks(''), []);
});
