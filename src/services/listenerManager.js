// Dynamic HTTP port listener management for isolated per-user Kindle portals.

function createListenerManager({ userApp, prefix = '' }) {
  const activeListeners = {}; // mapping: port (number) -> http.Server instance

  function startUserListener(port) {
    if (activeListeners[port]) {
      console.log(`Port listener :${port} is already running.`);
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      try {
        const server = userApp.listen(port, '0.0.0.0');
        let settled = false;

        server.once('listening', () => {
          if (!settled) {
            settled = true;
            activeListeners[port] = server;
            console.log(`[USER PORT] Server active & listening on: http://0.0.0.0:${port}${prefix}`);
            resolve(true);
          }
        });

        // Trap listener errors (EADDRINUSE) so it doesn't crash the main process
        server.on('error', (err) => {
          console.error(`Error on dynamic port listener :${port}:`, err.message);
          if (activeListeners[port]) {
            delete activeListeners[port];
          }
          if (!settled) {
            settled = true;
            resolve(false);
          }
        });
      } catch (err) {
        console.error(`Failed to bind to port :${port}:`, err);
        resolve(false);
      }
    });
  }

  function stopUserListener(port) {
    const server = activeListeners[port];
    if (server) {
      try {
        server.close(() => {
          console.log(`[USER PORT] Closed listener and freed port :${port}`);
        });
      } catch (err) {
        console.error(`Error shutting down listener on port :${port}:`, err);
      }
      delete activeListeners[port];
    }
  }

  function stopAllListeners() {
    for (const port of Object.keys(activeListeners)) {
      stopUserListener(Number(port));
    }
  }

  return {
    startUserListener,
    stopUserListener,
    stopAllListeners
  };
}

module.exports = {
  createListenerManager
};
