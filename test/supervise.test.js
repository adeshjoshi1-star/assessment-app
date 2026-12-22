'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { healthy, monitor } = require('../supervise');

test('startup grace, recovery resets failures, then one restart after five misses', async () => {
  const checks = [false,false,false,false,true,false,false,false,false,false];
  const delays = [];
  let stops = 0;
  await monitor(() => checks.shift(), () => stops++, ms => delays.push(ms), () => {});
  assert.equal(stops, 1);
  assert.equal(checks.length, 0);
  assert.deepEqual(delays, [120000, ...Array(9).fill(15000)]);
});

test('health probe accepts a working DB, rejects failure and times out a hung request', async t => {
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    assert.equal(req.url, '/api/health');
    if (mode === 'hang') return;
    if (mode === 'error') res.statusCode = 503;
    res.end(JSON.stringify({ database: mode === 'bad' ? 'failed' : 'ok' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const port = server.address().port;
  assert.equal(await healthy(port), true);
  mode = 'bad';
  assert.equal(await healthy(port), false);
  mode = 'error';
  assert.equal(await healthy(port), false);
  mode = 'hang';
  assert.equal(await healthy(port, 100), false);
});
