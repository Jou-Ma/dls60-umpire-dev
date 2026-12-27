import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Development saved matches use a Development-only storage key', () => {
  const app = read('../app.js');
  assert.match(app, /const STORAGE_KEY = 'dls60-umpire-dev-saved-v1';/);
  assert.doesNotMatch(app, /const STORAGE_KEY = 'dls60-umpire-saved-v1';/);
});

test('Development service worker only deletes Development caches', () => {
  const sw = read('../sw.js');
  assert.match(sw, /key\.startsWith\('dls60-umpire-dev-'\)/);
  assert.doesNotMatch(sw, /key\.startsWith\('dls60-umpire-'\)/);
});
