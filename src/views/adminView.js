const { escapeHtml } = require('../htmlUtils');
const { renderSettingsCard } = require('./adminPartials');

// Modern "Comics Now!" styled admin control panel (runs on 7979), relocatable
function renderAdminView(options) {
  const {
    libraryName,
    users,
    permissions,
    availableFolders,
    isScanning,
    error,
    success,
    baseUrl = '',
    userPortalUrl,
    scanIntervalValue = 0,
    scanIntervalUnit = 'hours',
    csrfToken = '',
    adminAuthEnabled = false,
    settings = {}
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const csrfInput = `<input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">`;
  const userPort = settings.port || 8080;
  const portalUrl = userPortalUrl || `http://localhost:${userPort}${cleanBaseUrl}/browse`;

  let alertBanner = '';
  if (error) {
    alertBanner = `<div class="banner error-banner">${escapeHtml(error)}</div>`;
  } else if (success) {
    alertBanner = `<div class="banner success-banner">${escapeHtml(success)}</div>`;
  }

  const userOptions = users
    .map((u) => `<option value="${u.id}">${escapeHtml(u.username)}</option>`)
    .join('');

  const folderOptions = [`<option value="/">Entire Library Root (/)</option>`]
    .concat(availableFolders.map((f) => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`))
    .join('');

  const userRows = users.map((u) => {
    const pinStatus = u.pinHash ? '<span class="badge-default">PIN Set</span>' : '<span style="color:#94a3b8;">No PIN</span>';
    const pinForm = `<form action="${cleanBaseUrl}/user/pin/${u.id}" method="POST" style="display:inline-flex; gap:6px; align-items:center; margin-right:6px;">
        ${csrfInput}
        <input type="password" name="pin" placeholder="New PIN (6+)" minlength="6" required style="width:110px; padding:4px 8px; font-size:12px;">
        <button type="submit" class="btn btn-secondary btn-sm">Set PIN</button>
      </form>`;
    const deleteBtn = `<form action="${cleanBaseUrl}/user/delete/${u.id}" method="POST" style="display:inline;" onsubmit="return confirm('Delete this user and all their folder permissions?')">
        ${csrfInput}
        <button type="submit" class="btn btn-danger btn-sm">Delete</button>
      </form>`;
    return `
      <tr>
        <td><strong>${escapeHtml(u.username)}</strong></td>
        <td>${pinStatus}</td>
        <td class="action-cell">${pinForm}${deleteBtn}</td>
      </tr>
    `;
  }).join('');

  const permissionRows = permissions.map((p) => {
    const folderLabel = p.allowedFolder === '' ? 'Entire Library Root (/)' : `📁 ${p.allowedFolder}`;
    const deleteBtn = `<form action="${cleanBaseUrl}/permission/delete/${p.id}" method="POST" style="display:inline;">
           ${csrfInput}
           <button type="submit" class="btn btn-danger btn-sm">Revoke</button>
         </form>`;
    return `
      <tr>
        <td><strong>${escapeHtml(p.username)}</strong></td>
        <td><span class="folder-badge">${escapeHtml(folderLabel)}</span></td>
        <td class="action-cell">${deleteBtn}</td>
      </tr>
    `;
  }).join('');

  const logoutHtml = adminAuthEnabled
    ? `<form action="${cleanBaseUrl}/logout" method="POST" style="display:inline;">
         ${csrfInput}
         <button type="submit" class="btn btn-danger btn-sm">Logout</button>
       </form>`
    : '';

  const settingsCardHtml = renderSettingsCard({
    cleanBaseUrl,
    csrfToken,
    settings: {
      libraryName: settings.libraryName || libraryName,
      port: settings.port || 8080,
      adminPort: settings.adminPort || 7979,
      adminHost: settings.adminHost || '127.0.0.1',
      basePath: settings.basePath !== undefined ? settings.basePath : cleanBaseUrl,
      scanIntervalValue,
      scanIntervalUnit,
      libraries: settings.libraries || [],
      requireLogin: Boolean(settings.requireLogin),
      allowPdfDownloads: settings.allowPdfDownloads !== false
    }
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Admin Panel - ${escapeHtml(libraryName)}</title>
  <link rel="stylesheet" href="${cleanBaseUrl}/styles/admin.css">
</head>
<body>
  <div class="admin-header">
    <div class="admin-logo">
      KINDLE SHELF<span class="admin-logo-sub">Server Console</span>
    </div>
    <div>
      <a href="${escapeHtml(portalUrl)}" target="_blank" class="btn btn-secondary btn-sm" style="display:inline-block; margin-right:10px;">🏠 User Portal (Port ${escapeHtml(userPort)})</a>
      ${logoutHtml}
    </div>
  </div>

  <div class="admin-container">
    ${alertBanner}

    <div class="card" style="margin-bottom: 30px;">
      <div class="card-title">
        <span>🔄 Core Library Scanner</span>
        <span class="status-text ${isScanning ? 'status-scanning' : 'status-idle'}">
          ${isScanning ? '● ACTIVE SCANNING' : '● SYSTEM IDLE'}
        </span>
      </div>
      <p style="margin-top:0; color:#94a3b8; font-size:14px;">The background scanner indexes book files, extracts metadata and builds the e-ink grayscale covers automatically. Rescans automatically clean up old missing files.</p>
      <div>
        <form action="${cleanBaseUrl}/scan" method="POST" style="display:inline;">
          ${csrfInput}
          <button type="submit" class="btn btn-primary" ${isScanning ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>
            ${isScanning ? 'Scanning Library...' : '🔄 Run Background Scan Now'}
          </button>
        </form>
      </div>

      <div style="margin-top: 20px; border-top: 1px solid rgba(139, 92, 246, 0.15); padding-top: 20px;">
        <h4 style="margin: 0 0 10px 0; color: #c084fc; font-size: 15px;">⏰ Auto-Scan Schedule</h4>
        <form action="${cleanBaseUrl}/scan/schedule" method="POST" style="display: flex; flex-wrap: wrap; gap: 15px; align-items: flex-end;">
          ${csrfInput}
          <div style="flex: 1; min-width: 150px;">
            <label for="scanIntervalValue" style="margin-bottom: 6px;">Interval Value (0 to disable)</label>
            <input type="number" id="scanIntervalValue" name="scanIntervalValue" value="${escapeHtml(scanIntervalValue)}" min="0" required style="width: 100%;">
          </div>
          <div style="flex: 1; min-width: 150px;">
            <label for="scanIntervalUnit" style="margin-bottom: 6px;">Interval Unit</label>
            <select id="scanIntervalUnit" name="scanIntervalUnit" required style="width: 100%;">
              <option value="hours" ${scanIntervalUnit === 'hours' ? 'selected' : ''}>Hours</option>
              <option value="days" ${scanIntervalUnit === 'days' ? 'selected' : ''}>Days</option>
              <option value="weeks" ${scanIntervalUnit === 'weeks' ? 'selected' : ''}>Weeks</option>
            </select>
          </div>
          <div>
            <button type="submit" class="btn btn-secondary" style="height: 38px; display: flex; align-items: center; justify-content: center;">Save Schedule</button>
          </div>
        </form>
        <p style="color:#94a3b8; font-size:11px; margin:8px 0 0 0;">
          ${scanIntervalValue > 0 ? `Currently scheduled to scan library automatically every <strong>${escapeHtml(scanIntervalValue)} ${escapeHtml(scanIntervalUnit)}</strong>.` : 'Automatic background library scanning is currently disabled.'}
        </p>
      </div>
    </div>

    ${settingsCardHtml}

    <div class="grid-layout">
      <div>
        <div class="card">
          <div class="card-title">👥 User Accounts</div>
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Auth</th>
                <th class="action-cell">Action</th>
              </tr>
            </thead>
            <tbody>
              ${userRows}
            </tbody>
          </table>
        </div>

        <div class="card">
          <div class="card-title">📂 Folder Access Permissions</div>
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Allowed Folder</th>
                <th class="action-cell">Action</th>
              </tr>
            </thead>
            <tbody>
              ${permissionRows}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="card">
          <div class="card-title">➕ Add User Account</div>
          <form action="${cleanBaseUrl}/user/add" method="POST">
            ${csrfInput}
            <div class="form-group">
              <label for="username">Username</label>
              <input type="text" id="username" name="username" placeholder="e.g. Kids, Guest, Alice" required autocomplete="off">
            </div>
            <div class="form-group">
              <label for="pin">PIN / Password (min 6 characters)</label>
              <input type="password" id="pin" name="pin" placeholder="At least 6 characters" minlength="6" required autocomplete="new-password">
              <p style="color:#94a3b8; font-size:11px; margin:5px 0 0 0;">Used to sign in on the single-port Kindle portal when Require Login is enabled.</p>
            </div>
            <button type="submit" class="btn btn-primary">Create User</button>
          </form>
        </div>

        <div class="card">
          <div class="card-title">🔑 Grant Folder Permission</div>
          <form action="${cleanBaseUrl}/permission/add" method="POST">
            ${csrfInput}
            <div class="form-group">
              <label for="userId">Select User</label>
              <select id="userId" name="userId" required>
                ${userOptions}
              </select>
            </div>
            <div class="form-group">
              <label for="folder">Select Library Folder</label>
              <select id="folder" name="folder" required>
                ${folderOptions}
              </select>
              <p style="color:#94a3b8; font-size:11px; margin:5px 0 0 0;">Users restricted to specific folders will see them as their Virtual Home Root. They cannot access other paths.</p>
            </div>
            <button type="submit" class="btn btn-primary">Grant Folder Access</button>
          </form>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

module.exports = {
  renderAdminView
};
