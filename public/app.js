'use strict';

const statusPill = document.getElementById('connectionStatus');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const form = document.getElementById('testForm');

const responseChart = new Chart(document.getElementById('responseChart'), {
  type: 'line',
  data: { labels: [], datasets: [
    { label: 'Avg response (ms)', data: [], borderColor: '#60a5fa', tension: 0.3 },
    { label: 'P95 response (ms)', data: [], borderColor: '#f59e0b', tension: 0.3 },
  ]},
  options: { animation: false, scales: { x: { display: false } } },
});

const resourceChart = new Chart(document.getElementById('resourceChart'), {
  type: 'line',
  data: { labels: [], datasets: [
    { label: 'Server CPU %', data: [], borderColor: '#34d399', tension: 0.3 },
    { label: 'Server RAM %', data: [], borderColor: '#f472b6', tension: 0.3 },
  ]},
  options: { animation: false, scales: { x: { display: false }, y: { min: 0, max: 100 } } },
});

function pushChartPoint(chart, label, values) {
  chart.data.labels.push(label);
  chart.data.datasets.forEach((ds, i) => ds.data.push(values[i]));
  if (chart.data.labels.length > 60) {
    chart.data.labels.shift();
    chart.data.datasets.forEach((ds) => ds.data.shift());
  }
  chart.update('none');
}

async function loadConfig() {
  const res = await fetch('/api/config');
  const cfg = await res.json();
  document.getElementById('authorizedDomains').textContent =
    cfg.authorizedDomains.length ? cfg.authorizedDomains.join(', ') : '(none configured - set AUTHORIZED_DOMAINS in .env)';
  document.getElementById('searchEnginesList').textContent = cfg.searchEnginesError
    ? `error reading searchEngines.json: ${cfg.searchEnginesError}`
    : cfg.searchEngines.length
      ? cfg.searchEngines.join(', ')
      : '(koi search engine enabled nahi hai)';

  // Pre-fill fields that have a hardcoded default in defaults.js (targetUrl,
  // searchKeywords, backlinkUrls), so nothing needs retyping on each visit -
  // only when the field is currently empty, so it never overwrites something
  // already typed.
  const defaults = cfg.testDefaults || {};
  if (!form.elements.targetUrl.value && defaults.targetUrl) {
    form.elements.targetUrl.value = defaults.targetUrl;
  } else if (!form.elements.targetUrl.value && cfg.authorizedDomains.length === 1) {
    form.elements.targetUrl.value = `https://${cfg.authorizedDomains[0]}`;
  }
  if (!form.elements.searchKeywords.value && defaults.searchKeywords) {
    form.elements.searchKeywords.value = defaults.searchKeywords;
  }
  if (!form.elements.backlinkUrls.value && defaults.backlinkUrls) {
    form.elements.backlinkUrls.value = defaults.backlinkUrls;
  }
}

async function loadRuns() {
  const res = await fetch('/api/tests');
  const runs = await res.json();
  const tbody = document.querySelector('#runsTable tbody');
  tbody.innerHTML = '';
  runs.forEach((run) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${new Date(run.started_at).toLocaleString()}</td>
      <td>${run.target_url}</td>
      <td>${run.status}</td>
      <td>
        <a href="/api/tests/${run.id}/export/json" target="_blank">JSON</a>
        <a href="/api/tests/${run.id}/export/csv" target="_blank">CSV</a>
        <a href="/api/tests/${run.id}/export/pdf" target="_blank">PDF</a>
      </td>`;
    tbody.appendChild(tr);
  });
}

function renderSnapshot(s) {
  document.getElementById('statSessions').textContent = `${s.sessionsCompleted}/${s.activeSessions}/${s.sessionsStarted}`;
  document.getElementById('statVisits').textContent = `${s.pageVisitsSuccess}/${s.pageVisitsFailed}`;
  document.getElementById('statAvgResponse').textContent = s.avgResponseMs ?? '-';
  document.getElementById('statP95').textContent = s.p95ResponseMs ?? '-';
  document.getElementById('statRps').textContent = s.requestsPerSecond ?? 0;
  document.getElementById('statErrorRate').textContent = `${s.errorRatePercent ?? 0}%`;
  document.getElementById('statCpu').textContent = s.serverMetric?.cpu_percent ?? 'n/a';
  document.getElementById('statRam').textContent = s.serverMetric?.ram_percent ?? 'n/a';

  const sc = s.scenarioCompleted || {};
  let summary = Object.entries(sc).map(([name, count]) => `${name}: ${count}`).join('  |  ') || '-';
  if (s.challengesHit) summary += `   (⚠ ${s.challengesHit} captcha/challenge screen skipped, not solved)`;
  document.getElementById('scenarioSummary').textContent = summary;

  const backlinkBlock = document.getElementById('backlinkSummaryBlock');
  if (s.backlinksChecked) {
    backlinkBlock.style.display = '';
    const working = s.backlinksChecked - (s.backlinksBroken || 0);
    document.getElementById('backlinkSummary').textContent =
      `${working}/${s.backlinksChecked} working` +
      (s.backlinksBroken ? `   (⚠ ${s.backlinksBroken} broken - link not found on the page; see exported report)` : '');
  } else {
    backlinkBlock.style.display = 'none';
  }

  pushChartPoint(responseChart, `${s.elapsedSeconds}s`, [s.avgResponseMs, s.p95ResponseMs]);
  pushChartPoint(resourceChart, `${s.elapsedSeconds}s`, [s.serverMetric?.cpu_percent ?? null, s.serverMetric?.ram_percent ?? null]);

  const running = s.status === 'running';
  startBtn.disabled = running;
  stopBtn.disabled = !running;

  if (!running && s.status !== 'pending') {
    loadRuns();
  }
}

function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    statusPill.textContent = 'live';
    statusPill.className = 'pill pill-ok';
  };
  ws.onclose = () => {
    statusPill.textContent = 'disconnected - retrying...';
    statusPill.className = 'pill pill-err';
    setTimeout(connectWs, 2000);
  };
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.type === 'test_update') renderSnapshot(msg.data);
  };
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  ['totalSessions', 'maxConcurrentSessions', 'rampUpSeconds', 'scrollDurationSeconds',
   'pagesPerSession', 'delayBetweenActionsMs', 'testDurationSeconds', 'cooldownSeconds']
    .forEach((key) => { data[key] = Number(data[key]); });

  // checkbox is "Show Chromium window" -> invert into the headless flag the API expects
  data.headless = data.headless_visible !== 'on';
  delete data.headless_visible;

  const res = await fetch('/api/tests/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) {
    alert(result.error || 'Failed to start test');
    return;
  }
  startBtn.disabled = true;
  stopBtn.disabled = false;
});

stopBtn.addEventListener('click', async () => {
  stopBtn.disabled = true;
  await fetch('/api/tests/stop', { method: 'POST' });
});

loadConfig();
loadRuns();
connectWs();
