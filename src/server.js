'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const config = require('./config/defaults');
const { createApiRouter } = require('./routes/api');
const { createWsServer } = require('./ws/wsServer');
const { createAuthChecker } = require('./utils/basicAuth');
const logger = require('./utils/logger');

const app = express();

const { username: authUser, password: authPass } = config.dashboardAuth;
let isAuthorized = null;
if (authUser && authPass) {
  isAuthorized = createAuthChecker(authUser, authPass);
  app.use((req, res, next) => {
    if (isAuthorized(req)) return next();
    res.set('WWW-Authenticate', 'Basic realm="Load Test Dashboard"');
    res.status(401).send('Authentication required');
  });
} else {
  logger.warn('DASHBOARD_USERNAME/DASHBOARD_PASSWORD are not set - the dashboard has NO login. ' +
    'Fine for local use; set both in .env before exposing this on a public server/VPS.');
}

app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

const httpServer = http.createServer(app);
const { broadcast } = createWsServer(httpServer, { isAuthorized });

app.use('/api', createApiRouter({ broadcast }));

if (!config.authorizedDomains.length) {
  logger.warn('AUTHORIZED_DOMAINS is empty - no test will be allowed to start until you set it in .env');
}

httpServer.listen(config.port, config.host, () => {
  logger.info(`Load test dashboard running at http://${config.host}:${config.port}`);
});

process.on('SIGINT', () => {
  logger.info('Shutting down');
  httpServer.close(() => process.exit(0));
});
