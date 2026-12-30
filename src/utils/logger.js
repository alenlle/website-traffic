'use strict';

const fs = require('fs');
const path = require('path');

const logDir = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, 'activity.log');

function write(level, message, meta) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    message,
    ...(meta ? { meta } : {}),
  });
  fs.appendFile(logFile, line + '\n', () => {});
  // eslint-disable-next-line no-console
  console[level === 'error' ? 'error' : 'log'](`[${level}] ${message}`, meta || '');
}

module.exports = {
  info: (msg, meta) => write('info', msg, meta),
  warn: (msg, meta) => write('warn', msg, meta),
  error: (msg, meta) => write('error', msg, meta),
};
