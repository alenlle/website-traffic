'use strict';

const logger = require('../utils/logger');

/**
 * Polls the operator's own server-agent (see server-agent/agent.js) for real
 * CPU/RAM/network numbers during a test run. Without an agent configured,
 * server-side resource metrics simply aren't available to a remote browser
 * client - this never invents numbers, it records source:'unavailable'.
 */
class ServerMonitor {
  constructor({ agentUrl, agentToken, intervalMs = 2000, onSample }) {
    this.agentUrl = agentUrl;
    this.agentToken = agentToken;
    this.intervalMs = intervalMs;
    this.onSample = onSample;
    this.timer = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this._pollOnce(), this.intervalMs);
    this._pollOnce();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async _pollOnce() {
    if (!this.agentUrl) {
      this.onSample({
        captured_at: new Date().toISOString(),
        cpu_percent: null,
        ram_percent: null,
        ram_used_mb: null,
        network_rx_kbps: null,
        network_tx_kbps: null,
        concurrent_connections: null,
        source: 'unavailable',
      });
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(this.agentUrl, {
        headers: this.agentToken ? { Authorization: `Bearer ${this.agentToken}` } : {},
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`agent responded ${res.status}`);
      const data = await res.json();

      this.onSample({
        captured_at: new Date().toISOString(),
        cpu_percent: data.cpuPercent ?? null,
        ram_percent: data.ramPercent ?? null,
        ram_used_mb: data.ramUsedMb ?? null,
        network_rx_kbps: data.networkRxKbps ?? null,
        network_tx_kbps: data.networkTxKbps ?? null,
        concurrent_connections: data.concurrentConnections ?? null,
        source: 'agent',
      });
    } catch (err) {
      logger.warn('Server agent poll failed', { error: err.message });
      this.onSample({
        captured_at: new Date().toISOString(),
        cpu_percent: null,
        ram_percent: null,
        ram_used_mb: null,
        network_rx_kbps: null,
        network_tx_kbps: null,
        concurrent_connections: null,
        source: 'unavailable',
      });
    }
  }
}

module.exports = { ServerMonitor };
