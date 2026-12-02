const fs = require('fs');

// Periodic background library scan scheduler driven by config.json.
function createScanScheduler({ configPath, scanLibrary }) {
  let scanIntervalId = null;

  function stopScanScheduler() {
    if (scanIntervalId) {
      clearInterval(scanIntervalId);
      scanIntervalId = null;
    }
  }

  function setupScanScheduler() {
    stopScanScheduler();

    try {
      if (!fs.existsSync(configPath)) {
        console.log('[SCHEDULER] Config file config.json does not exist, skipping scheduler setup.');
        return;
      }
      const currentConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const value = parseInt(currentConfig.scanIntervalValue, 10);
      const unit = currentConfig.scanIntervalUnit || 'hours';

      if (isNaN(value) || value <= 0) {
        console.log('[SCHEDULER] Scheduled scanning is disabled (interval <= 0 or not configured).');
        return;
      }

      let intervalMs = 0;
      if (unit === 'hours') {
        intervalMs = value * 60 * 60 * 1000;
      } else if (unit === 'days') {
        intervalMs = value * 24 * 60 * 60 * 1000;
      } else if (unit === 'weeks') {
        intervalMs = value * 7 * 24 * 60 * 60 * 1000;
      } else {
        console.warn(`[SCHEDULER] Invalid interval unit "${unit}", defaulting to hours.`);
        intervalMs = value * 60 * 60 * 1000;
      }

      console.log(`[SCHEDULER] Scheduling background library scans every ${value} ${unit} (in ${intervalMs} ms)`);

      scanIntervalId = setInterval(() => {
        console.log('[SCHEDULER] Triggering scheduled background library scan...');
        scanLibrary().catch((err) => console.error('[SCHEDULER] Scheduled scan error:', err));
      }, intervalMs);
    } catch (err) {
      console.error('[SCHEDULER] Failed to setup scan scheduler:', err);
    }
  }

  return {
    setupScanScheduler,
    stopScanScheduler
  };
}

module.exports = {
  createScanScheduler
};
