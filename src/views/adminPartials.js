const { escapeHtml } = require('../htmlUtils');

function renderAdminLoginView({ libraryName = 'Kindle Bookshelf', baseUrl = '', error = null, csrfToken = '' }) {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const alertBanner = error
    ? `<div class="banner error-banner">${escapeHtml(error)}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Admin Login - ${escapeHtml(libraryName)}</title>
  <link rel="stylesheet" href="${escapeHtml(`${cleanBaseUrl}/styles/admin.css`)}">
</head>
<body>
  <div class="admin-header">
    <div class="admin-logo">
      KINDLE SHELF<span class="admin-logo-sub">Admin Login</span>
    </div>
  </div>
  <div class="admin-container" style="max-width: 440px;">
    ${alertBanner}
    <div class="card">
      <div class="card-title">🔒 Administrator Sign In</div>
      <form action="${escapeHtml(`${cleanBaseUrl}/login`)}" method="POST">
        <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">
        <div class="form-group">
          <label for="password">Admin Password</label>
          <input type="password" id="password" name="password" required autocomplete="current-password">
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;">Sign In</button>
      </form>
    </div>
  </div>
</body>
</html>`;
}

function renderSettingsCard({ cleanBaseUrl, csrfToken, settings }) {
  const librariesText = Array.isArray(settings.libraries) ? settings.libraries.join('\n') : '';
  return `
    <div class="card" style="margin-bottom: 30px;">
      <div class="card-title">⚙️ Server &amp; Library Settings (config.json)</div>
      <form action="${escapeHtml(`${cleanBaseUrl}/settings`)}" method="POST">
        <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 15px;">
          <div class="form-group">
            <label for="libraryName">Library Name</label>
            <input type="text" id="libraryName" name="libraryName" value="${escapeHtml(settings.libraryName)}" required>
          </div>
          <div class="form-group">
            <label for="port">User Portal Port</label>
            <input type="number" id="port" name="port" value="${escapeHtml(settings.port)}" min="1024" max="65535" required>
          </div>
          <div class="form-group">
            <label for="adminPort">Admin Console Port</label>
            <input type="number" id="adminPort" name="adminPort" value="${escapeHtml(settings.adminPort)}" min="1024" max="65535" required>
          </div>
          <div class="form-group">
            <label for="adminHost">Admin Bind Host</label>
            <input type="text" id="adminHost" name="adminHost" value="${escapeHtml(settings.adminHost)}" placeholder="127.0.0.1" required>
          </div>
          <div class="form-group">
            <label for="basePath">Subfolder URL (basePath)</label>
            <input type="text" id="basePath" name="basePath" value="${escapeHtml(settings.basePath)}" placeholder="/books or leave blank">
          </div>
          <div class="form-group">
            <label for="settingsScanValue">Auto-Scan Interval</label>
            <div style="display:flex; gap:8px;">
              <input type="number" id="settingsScanValue" name="scanIntervalValue" value="${escapeHtml(settings.scanIntervalValue)}" min="0" required style="width:90px;">
              <select name="scanIntervalUnit" style="flex:1;">
                <option value="hours" ${settings.scanIntervalUnit === 'hours' ? 'selected' : ''}>Hours</option>
                <option value="days" ${settings.scanIntervalUnit === 'days' ? 'selected' : ''}>Days</option>
                <option value="weeks" ${settings.scanIntervalUnit === 'weeks' ? 'selected' : ''}>Weeks</option>
              </select>
            </div>
          </div>
        </div>
        <div class="form-group">
          <label for="libraries">Library Directories (one path per line)</label>
          <textarea id="libraries" name="libraries" rows="3" style="width:100%; padding:10px; border-radius:6px; border:1px solid #334155; background:#0f172a; color:#f8fafc; font-family:monospace;" required>${escapeHtml(librariesText)}</textarea>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 20px; align-items: center; margin-bottom: 16px;">
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; margin:0;">
            <input type="checkbox" name="requireLogin" value="1" ${settings.requireLogin ? 'checked' : ''} style="width:auto;">
            <span>Require User Login on Kindle Portal (single-port auth)</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; margin:0;">
            <input type="checkbox" name="allowPdfDownloads" value="1" ${settings.allowPdfDownloads !== false ? 'checked' : ''} style="width:auto;">
            <span>Allow PDF Downloads on E-Ink Devices (Kindle / Kobo)</span>
          </label>
          <div style="flex:1; min-width:220px;">
            <label for="adminPassword" style="margin-bottom:4px;">New Admin Password (leave blank to keep current)</label>
            <input type="password" id="adminPassword" name="adminPassword" minlength="8" placeholder="Optional new password (min 8 chars)" autocomplete="new-password">
          </div>
        </div>
        <button type="submit" class="btn btn-primary">Save Settings</button>
        <span style="color:#94a3b8; font-size:12px; margin-left:10px;">Port, host, and basePath changes apply on server restart.</span>
      </form>
    </div>
  `;
}

module.exports = {
  renderAdminLoginView,
  renderSettingsCard
};
