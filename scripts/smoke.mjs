import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const logs = await mkdtemp(join(tmpdir(), 'ai-exchange-smoke-'));
const children = [];
const streams = [];
let cleanupPromise;

function cleanup() {
  return cleanupPromise ??= (async () => {
    await Promise.all(children.map(stop));
    await Promise.all(streams.map(stream => new Promise(resolve => stream.end(resolve))));
    await rm(logs, { recursive: true, force: true });
  })();
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    void cleanup().then(() => process.exit(code), error => {
      console.error(error);
      process.exit(code);
    });
  });
}

async function requireFreePort(port) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', resolve);
  });
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
}

function start(name, command, args, cwd) {
  assert.equal(cleanupPromise, undefined, 'Cannot start a server during cleanup');
  const log = createWriteStream(join(logs, `${name}.log`), { flags: 'a' });
  streams.push(log);
  const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('error', error => { child.startError = error; });
  children.push(child);
  return child;
}

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const force = setTimeout(() => child.kill('SIGKILL'), 5_000);
  try { await exited; } finally { clearTimeout(force); }
}

async function waitFor(url, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.startError) throw child.startError;
    assert.equal(child.exitCode, null, `Process exited while waiting for ${url}`);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1_000) })).ok) return;
    } catch { /* A new process may not be listening yet. */ }
    await delay(250);
  }
  assert.fail(`Timed out waiting for ${url}`);
}

const startJava = () => start('server', 'java', ['-Xmx512m', '-jar', 'apps/server/target/server-0.1.0.jar',
  '--aiexchange.journal-directory=' + join(logs, 'journals')], root);
const dashboardUrl = 'http://127.0.0.1:3000';
const statusUrl = 'http://127.0.0.1:8080/api/v1/status';
const get = url => fetch(url, { signal: AbortSignal.timeout(5_000) });

async function assertPage(label, forbidden) {
  const response = await get(dashboardUrl);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes(label), `Missing page state: ${label}`);
  assert.ok(!html.includes(forbidden), `Stale page state: ${forbidden}`);
  assert.ok(html.includes('Synthetic market'));
}

async function market(path, body, origin = dashboardUrl) {
  return fetch(dashboardUrl + '/api/market/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json', origin } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(path.endsWith('/events') ? 35_000 : 30_000),
  });
}

async function marketJson(path, body, status = 200) {
  const response = await market(path, body);
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

async function frame(reader, pending = '') {
  while (!pending.includes('\n\n')) {
    const { value, done } = await reader.read();
    assert.ok(!done, 'Stream ended before a complete frame');
    pending += value;
  }
  const boundary = pending.indexOf('\n\n');
  const data = pending.slice(0, boundary).split('\n').find(line => line.startsWith('data: '));
  const remainder = pending.slice(boundary + 2);
  return data ? [JSON.parse(data.slice(6)), remainder] : frame(reader, remainder);
}

async function verifyWebMarket() {
  assert.deepEqual(await marketJson('current'), { market: null });
  const config = { scenarioId: 'aix-demo', seed: '42', agentCount: 300 };
  assert.equal((await market('create', config, 'http://other.invalid')).status, 403);
  const created = await marketJson('create', config, 201);
  const id = created.run.runId;
  const stream = await market(id + '/events');
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const [first, pending] = await frame(reader);
    assert.equal(first.run.processedEvents, '0');
    const advanced = await marketJson(id + '/advance', { events: 1200 });
    assert.equal(advanced.run.processedEvents, '1200');
    assert.ok(BigInt(advanced.run.tradeCount) > 0n);
    assert.ok(advanced.book.bids.length && advanced.book.asks.length);
    let latest = first;
    let remainder = pending;
    while (BigInt(latest.run.revision) < BigInt(advanced.run.revision)) {
      [latest, remainder] = await frame(reader, remainder);
    }
    assert.equal(latest.run.stateHash, advanced.run.stateHash);
  } finally {
    await reader.cancel();
  }
  const reconnect = await market(id + '/events');
  const replacement = reconnect.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    const [fresh] = await frame(replacement);
    assert.equal(fresh.run.processedEvents, '1200');
  } finally {
    await replacement.cancel();
  }
  const traderPage = await marketJson(id + '/agents?cursor=15&limit=15');
  assert.equal(traderPage.items[0].traderId, '16');
  const stopped = await marketJson(id + '/stop', {});
  assert.equal(stopped.run.status, 'STOPPED');
  const replay = await marketJson(id + '/replay-verifications', {});
  assert.equal(replay.sealed, true);
  assert.equal(replay.stateHash, stopped.run.stateHash);
  assert.ok((await (await get(dashboardUrl)).text()).includes(stopped.run.stateHash));
}

async function profile(java, web) {
  const peak = { javaKiB: 0, nextKiB: 0 };
  function sample() {
    // next start can run its server in a child. Sum the resident sizes of each process tree.
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' }).trim().split('\n')
      .map(line => line.trim().split(/\s+/).map(Number));
    function resident(pid) {
      return (rows.find(row => row[0] === pid)?.[2] ?? 0)
        + rows.filter(row => row[1] === pid).reduce((sum, row) => sum + resident(row[0]), 0);
    }
    peak.javaKiB = Math.max(peak.javaKiB, resident(java.pid));
    peak.nextKiB = Math.max(peak.nextKiB, resident(web.pid));
  }

  sample();
  const timer = setInterval(sample, 500);
  try {
    const start = performance.now();
    const created = await marketJson('create', { scenarioId: 'aix-500', seed: '42', agentCount: 500 }, 201);
    const id = created.run.runId;
    const stream = await market(id + '/events');
    assert.equal(stream.status, 200);
    // The server renews connections every 30 seconds. Open a new stream immediately on EOF.
    const client = new AbortController();
    let updates = 0;
    let terminal;
    const consume = async () => {
      let response = stream;
      try {
        while (!client.signal.aborted && !terminal) {
          assert.equal(response.status, 200);
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          const cancel = () => void reader.cancel().catch(() => {});
          client.signal.addEventListener('abort', cancel, { once: true });
          let pending = '';
          try {
            while (!client.signal.aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              pending += value;
              let boundary;
              while ((boundary = pending.indexOf('\n\n')) !== -1) {
                const data = pending.slice(0, boundary).split('\n').find(line => line.startsWith('data: '));
                pending = pending.slice(boundary + 2);
                if (!data) continue;
                const view = JSON.parse(data.slice(6));
                updates++;
                if (view.run.status === 'COMPLETED') terminal = view.run;
              }
            }
          } finally {
            client.signal.removeEventListener('abort', cancel);
          }
          if (!terminal && !client.signal.aborted) response = await market(id + '/events');
        }
      } catch (error) {
        if (!client.signal.aborted) throw error;
      }
    };
    const observation = consume();
    observation.catch(() => {});
    try {
      let current = created;
      while (current.run.status === 'READY') current = await marketJson(id + '/advance', { events: 2000 });
      const elapsedSeconds = (performance.now() - start) / 1000;
      await observation;
      assert.equal(current.run.status, 'COMPLETED');
      assert.equal(current.run.processedEvents, '100000');
      assert.equal(current.run.tradeCount, '25016');
      assert.equal(terminal.stateHash, current.run.stateHash);
      const replay = await marketJson(id + '/replay-verifications', {});
      assert.equal(replay.stateHash, current.run.stateHash);
      assert.equal(replay.eventDigest, 'c15e6d6b7831c6404ade3e50c1d6503aaaa6aaa8e6247641b85165cf00d749a1');
      console.log('500-trader web profile', JSON.stringify({ elapsedSeconds, updates, ...peak, replay }));
    } finally {
      client.abort();
      await observation.catch(() => {});
    }
  } finally {
    clearInterval(timer);
  }
}

try {
  await requireFreePort(8080);
  await requireFreePort(3000);
  let java = startJava();
  const web = start('dashboard', process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1'], join(root, 'apps/dashboard'));
  await waitFor(statusUrl, java);
  await waitFor(dashboardUrl, web);
  const status = await get(statusUrl);
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { name: 'AI Exchange', stage: 'market', simulationAvailable: true });
  const health = await get('http://127.0.0.1:8080/actuator/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'UP');
  await assertPage('Backend connected', 'Backend unavailable');
  await stop(java);
  await assertPage('Backend unavailable', 'Backend connected');
  java = startJava();
  await waitFor(statusUrl, java);
  await assertPage('Backend connected', 'Backend unavailable');
  await verifyWebMarket();
  if (process.argv.includes('--profile')) await profile(java, web);
  console.log('Smoke passed: live API, dashboard, SSE reconnect, offline recovery and journal replay.');
} catch (error) {
  for (const name of ['server', 'dashboard']) {
    console.error(await readFile(join(logs, `${name}.log`), 'utf8').catch(() => ''));
  }
  throw error;
} finally {
  await cleanup();
}
