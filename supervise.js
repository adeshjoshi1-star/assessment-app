'use strict';
const { fork } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

async function healthy(port, timeout = 10000) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/health', {
      signal: AbortSignal.timeout(timeout), redirect: 'error'
    });
    return response.ok && (await response.json()).database === 'ok';
  } catch {
    return false;
  }
}

// Run outside the web process so a blocked event loop cannot stall the check.
// Only one server ever owns the SQLite files. Railway replaces the container.
async function monitor(check, stop, delay = wait, warn = console.warn) {
  await delay(120000);
  let failures = 0;
  for (;;) {
    if (await check()) failures = 0;
    else {
      warn('Portal health check failed (' + ++failures + '/5)');
      if (failures >= 5) return stop();
    }
    await delay(15000);
  }
}

if (require.main === module) {
  const server = fork(require.resolve('./server.js'), [], { stdio: 'inherit' });
  let stopping = false;
  function stop(signal = 'SIGTERM') {
    if (stopping) return;
    stopping = true;
    server.kill(signal);
    setTimeout(() => server.kill('SIGKILL'), 15000).unref();
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => stop(signal));
  server.once('exit', (code, signal) => {
    console.error('Portal server exited', { code, signal });
    process.exit(code ?? 1);
  });
  monitor(() => healthy(process.env.PORT || 3000), stop).catch(error => {
    console.error('Portal monitor failed', error.message);
    stop();
  });
}

module.exports = { healthy, monitor };
