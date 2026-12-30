'use strict';

const { WebSocketServer } = require('ws');

function createWsServer(httpServer, { isAuthorized } = {}) {
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    // Same check as the HTTP dashboard/API - the WS upgrade handshake
    // bypasses Express middleware entirely, so it needs its own guard.
    verifyClient: isAuthorized ? ({ req }) => isAuthorized(req) : undefined,
  });

  function broadcast(message) {
    const payload = JSON.stringify(message);
    wss.clients.forEach((client) => {
      if (client.readyState === 1) client.send(payload);
    });
  }

  wss.on('connection', (socket) => {
    socket.send(JSON.stringify({ type: 'connected' }));
  });

  return { wss, broadcast };
}

module.exports = { createWsServer };
