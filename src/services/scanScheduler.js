const fs = require('fs');

const MAX_TIMEOUT_MS = 2147483647; // Max 32-bit signed int delay for Node timers
const MAX_SCAN_INTERVAL_MS = 366 * 24 * 60 * 60 * 1000; // 1 year cap

function computeIntervalMs(value, unit) {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (unit === 'hours') return value * 60 * 60 * 1000;
  if (unit === 'days') return value * 24 * 60 * 60 * 1000;
  if (unit === 'weeks') return value * 7 * 24 * 60 * 60 * 1000;
  return value * 60 * 60 * 1000;
}

// Periodic background library scan scheduler driven by config.json.
function createScanScheduler({ configPath, scanLibrary }) {
  let scanTimeoutId = null;

  function stopScanScheduler() {
    if (scanTimeoutId) {
      clearTimeout(scanTimeoutId);
      scanTimeoutId = null;
    }
  }

  function scheduleNext(remainingMs, fullIntervalMs) {
    const delay = Math.min(remainingMs, MAX_TIMEOUT_MS);
    scanTimeoutId = setTimeout(() => {
      const left = remainingMs - delay;
      if (left > 0) {
        scheduleNext(left, fullIntervalMs);
        return;
      }
      console.log('[SCHEDULER] Triggering scheduled background library scan...');
      scanLibrary().catch((err) => console.error('[SCHEDULER] Scheduled scan error:', err));
      scheduleNext(fullIntervalMs, fullIntervalMs);
    }, delay);
    if (typeof scanTimeoutId.unref === 'function') {
      scanTimeoutId.unref();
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

      if (!['hours', 'days', 'weeks'].includes(unit)) {
        console.warn(`[SCHEDULER] Invalid interval unit "${unit}", defaulting to hours.`);
      }
      const intervalMs = Math.min(computeIntervalMs(value, unit), MAX_SCAN_INTERVAL_MS);

      console.log(`[SCHEDULER] Scheduling background library scans every ${value} ${unit} (in ${intervalMs} ms)`);
      scheduleNext(intervalMs, intervalMs);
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
  MAX_TIMEOUT_MS,
  MAX_SCAN_INTERVAL_MS,
  computeIntervalMs,
  createScanScheduler
};
