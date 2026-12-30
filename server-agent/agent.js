'use strict';

/**
 * Minimal metrics agent - run THIS on the server you own, next to the site
 * being tested. The load-test tool polls it over HTTP (bearer-token
 * protected) during a run to get real CPU/RAM/network numbers instead of
 * guessing them from the browser side.
 *
 * Usage:
 *   AGENT_PORT=4100 AGENT_TOKEN=change_me_shared_secret node server-agent/agent.js
 */

const http = require('http');
const os = require('os');
const fs = require('fs');

const PORT = Number(process.env.AGENT_PORT) || 4100;
const TOKEN = process.env.AGENT_TOKEN || 'change_me_shared_secret';

function cpuSnapshot() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const t of Object.values(cpu.times)) total += t;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

function cpuPercentOverWindow(windowMs) {
  return new Promise((resolve) => {
    const start = cpuSnapshot();
    setTimeout(() => {
      const end = cpuSnapshot();
      const idleDelta = end.idle - start.idle;
      const totalDelta = end.total - start.total;
      const usedPercent = totalDelta === 0 ? 0 : 100 * (1 - idleDelta / totalDelta);
      resolve(Number(usedPercent.toFixed(2)));
    }, windowMs);
  });
}

function readProcNetDev() {
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    let rxTotal = 0;
    let txTotal = 0;
    text
      .split('\n')
      .slice(2)
      .forEach((line) => {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 10 || parts[0].startsWith('lo:')) return;
        rxTotal += Number(parts[1]) || 0;
        txTotal += Number(parts[9]) || 0;
      });
    return { rxTotal, txTotal, ts: Date.now() };
  } catch {
    return null; // not Linux / not readable - network throughput stays null
  }
}

let lastNet = readProcNetDev();

function networkKbpsSinceLast() {
  const current = readProcNetDev();
  if (!current || !lastNet) {
    lastNet = current;
    return { rx: null, tx: null };
  }
  const dtSeconds = (current.ts - lastNet.ts) / 1000 || 1;
  const rxKbps = ((current.rxTotal - lastNet.rxTotal) / 1024 / dtSeconds) || 0;
  const txKbps = ((current.txTotal - lastNet.txTotal) / 1024 / dtSeconds) || 0;
  lastNet = current;
  return { rx: Number(rxKbps.toFixed(2)), tx: Number(txKbps.toFixed(2)) };
}

const server = http.createServer(async (req, res) => {
  if (req.url !== '/metrics') {
    res.writeHead(404).end('not found');
    return;
  }
  const authHeader = req.headers.authorization || '';
  if (authHeader !== `Bearer ${TOKEN}`) {
    res.writeHead(401).end('unauthorized');
    return;
  }

  const cpuPercent = await cpuPercentOverWindow(300);
  const totalMb = os.totalmem() / 1024 / 1024;
  const freeMb = os.freemem() / 1024 / 1024;
  const usedMb = totalMb - freeMb;
  const net = networkKbpsSinceLast();

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      cpuPercent,
      ramPercent: Number(((usedMb / totalMb) * 100).toFixed(2)),
      ramUsedMb: Number(usedMb.toFixed(1)),
      networkRxKbps: net.rx,
      networkTxKbps: net.tx,
      concurrentConnections: null,
    })
  );
});

server.listen(PORT, () => {
  console.log(`Server metrics agent listening on :${PORT} (token required)`);
});
