import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createJsonStore } from '../src/store.js';

test('json store writes and reads back data', async () => {
  const file = path.join(os.tmpdir(), `gesture-synth-store-test-${Date.now()}.json`);
  const store = createJsonStore(file, []);

  await store.write((data) => [...data, { id: 1, name: 'first' }]);
  await store.write((data) => [...data, { id: 2, name: 'second' }]);

  const data = await store.read();
  assert.equal(data.length, 2);
  assert.equal(data[0].name, 'first');
  assert.equal(data[1].name, 'second');
});

test('json store starts from the provided default', async () => {
  const file = path.join(os.tmpdir(), `gesture-synth-store-empty-${Date.now()}.json`);
  const store = createJsonStore(file, []);
  const data = await store.read();
  assert.deepEqual(data, []);
});
