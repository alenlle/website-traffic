'use strict';

const fs = require('fs');
const path = require('path');
const { Parser } = require('json2csv');
const PDFDocument = require('pdfkit');
const { statements } = require('../db/database');

const outputDir = path.join(__dirname, '..', '..', 'reports-output');
if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

function percentile(sortedValues, p) {
  if (sortedValues.length === 0) return null;
  const idx = Math.min(sortedValues.length - 1, Math.ceil((p / 100) * sortedValues.length) - 1);
  return sortedValues[Math.max(0, idx)];
}

function buildReportData(testRunId) {
  const run = statements.getTestRun.get(testRunId);
  if (!run) throw new Error(`Test run not found: ${testRunId}`);

  const visits = statements.pageVisitsForRun.all(testRunId);
  const sessions = statements.sessionsForRun.all(testRunId);
  const serverMetrics = statements.serverMetricsForRun.all(testRunId);

  const responseTimes = visits.map((v) => v.navigation_ms).filter((v) => typeof v === 'number').sort((a, b) => a - b);
  const successCount = visits.filter((v) => v.success).length;
  const errorCount = visits.length - successCount;

  const cpuSamples = serverMetrics.map((m) => m.cpu_percent).filter((v) => typeof v === 'number');
  const ramSamples = serverMetrics.map((m) => m.ram_percent).filter((v) => typeof v === 'number');
  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

  // Each session opens one tab per route (direct + every enabled search engine),
  // so results are grouped by page_visits.scenario (the tab), not by session.
  const scenarioResults = {};
  const scenarios = [...new Set(visits.map((v) => v.scenario).filter(Boolean))];
  for (const scenario of scenarios) {
    const scenarioVisits = visits.filter((v) => v.scenario === scenario);
    const sessionIds = new Set(scenarioVisits.map((v) => v.session_id));
    scenarioResults[scenario] = {
      sessions: sessionIds.size,
      pageVisits: scenarioVisits.length,
      successRate: scenarioVisits.length
        ? Number(((scenarioVisits.filter((v) => v.success).length / scenarioVisits.length) * 100).toFixed(2))
        : null,
    };
  }

  // Link-health detail: "backlink_check" rows are the actual health checks
  // (one per backlink URL, success = your link was found there) - distinct
  // from "backlink", which is the page_visit for the landing page it led to.
  const backlinkChecks = visits.filter((v) => v.scenario === 'backlink_check');
  const backlinkDetails = backlinkChecks.map((v) => ({
    backlinkUrl: v.url,
    yourLinkFound: !!v.success,
    checkedAt: v.visited_at,
  }));

  return {
    testRunId,
    targetUrl: run.target_url,
    status: run.status,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    stopReason: run.stop_reason,
    config: JSON.parse(run.config_json),
    totals: {
      sessions: sessions.length,
      totalRequests: visits.length,
      avgResponseMs: avg(responseTimes) ? Math.round(avg(responseTimes)) : null,
      p95ResponseMs: percentile(responseTimes, 95),
      maxResponseMs: responseTimes.length ? responseTimes[responseTimes.length - 1] : null,
      errorPercent: visits.length ? Number(((errorCount / visits.length) * 100).toFixed(2)) : null,
      avgCpuPercent: avg(cpuSamples) !== null ? Number(avg(cpuSamples).toFixed(2)) : null,
      avgRamPercent: avg(ramSamples) !== null ? Number(avg(ramSamples).toFixed(2)) : null,
    },
    scenarioResults,
    backlinkHealth: backlinkDetails.length
      ? {
          checked: backlinkDetails.length,
          broken: backlinkDetails.filter((d) => !d.yourLinkFound).length,
          details: backlinkDetails,
        }
      : null,
    bottlenecks: detectBottlenecks({ responseTimes, cpuSamples, ramSamples, errorCount, totalVisits: visits.length }),
    visits,
    serverMetrics,
  };
}

function detectBottlenecks({ responseTimes, cpuSamples, ramSamples, errorCount, totalVisits }) {
  const notes = [];
  const p95 = percentile(responseTimes, 95);
  if (p95 && p95 > 3000) notes.push(`High p95 response time (${Math.round(p95)}ms) - investigate slow endpoints.`);
  if (cpuSamples.length && Math.max(...cpuSamples) > 85) notes.push('Server CPU exceeded 85% during the test.');
  if (ramSamples.length && Math.max(...ramSamples) > 90) notes.push('Server RAM exceeded 90% during the test.');
  if (totalVisits && errorCount / totalVisits > 0.1) notes.push('Error rate exceeded 10% of page visits.');
  if (!notes.length) notes.push('No significant bottlenecks detected at this load level.');
  return notes;
}

function exportJson(testRunId) {
  const data = buildReportData(testRunId);
  const filePath = path.join(outputDir, `report-${testRunId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  return filePath;
}

function exportCsv(testRunId) {
  const data = buildReportData(testRunId);
  const parser = new Parser();
  const csv = parser.parse(data.visits);
  const filePath = path.join(outputDir, `report-${testRunId}.csv`);
  fs.writeFileSync(filePath, csv);
  return filePath;
}

function exportPdf(testRunId) {
  const data = buildReportData(testRunId);
  const filePath = path.join(outputDir, `report-${testRunId}.pdf`);
  const doc = new PDFDocument({ margin: 40 });
  const writeStream = fs.createWriteStream(filePath);
  const finished = new Promise((resolve, reject) => {
    writeStream.on('finish', resolve);
    writeStream.on('error', reject);
  });
  doc.pipe(writeStream);

  doc.fontSize(18).text('Website Load Test Report', { underline: true });
  doc.moveDown();
  doc.fontSize(10);
  doc.text(`Target URL: ${data.targetUrl}`);
  doc.text(`Test Run ID: ${data.testRunId}`);
  doc.text(`Started: ${data.startedAt}    Ended: ${data.endedAt || 'n/a'}`);
  doc.text(`Status: ${data.status}    Stop reason: ${data.stopReason || 'n/a'}`);
  doc.moveDown();

  doc.fontSize(14).text('Summary');
  doc.fontSize(10);
  Object.entries(data.totals).forEach(([key, value]) => doc.text(`${key}: ${value ?? 'n/a'}`));
  doc.moveDown();

  doc.fontSize(14).text('Scenario Results');
  doc.fontSize(10);
  Object.entries(data.scenarioResults).forEach(([scenario, result]) => {
    doc.text(`${scenario}: sessions=${result.sessions}, pageVisits=${result.pageVisits}, successRate=${result.successRate ?? 'n/a'}%`);
  });
  doc.moveDown();

  if (data.backlinkHealth) {
    doc.fontSize(14).text('Backlink Link-Health');
    doc.fontSize(10);
    doc.text(`Checked: ${data.backlinkHealth.checked}    Broken: ${data.backlinkHealth.broken}`);
    data.backlinkHealth.details.forEach((d) => {
      doc.text(`- [${d.yourLinkFound ? 'OK' : 'BROKEN'}] ${d.backlinkUrl}`);
    });
    doc.moveDown();
  }

  doc.fontSize(14).text('Bottlenecks / Notes');
  doc.fontSize(10);
  data.bottlenecks.forEach((note) => doc.text(`- ${note}`));

  doc.end();
  return finished.then(() => filePath);
}

module.exports = { buildReportData, exportJson, exportCsv, exportPdf };
