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
    const pinForm = `<form action="${escapeHtml(`${cleanBaseUrl}/user/pin/${u.id}`)}" method="POST" style="display:inline-flex; gap:6px; align-items:center; margin-right:6px;">
        ${csrfInput}
        <input type="password" name="pin" placeholder="New PIN (6+)" minlength="6" required style="width:110px; padding:4px 8px; font-size:12px;">
        <button type="submit" class="btn btn-secondary btn-sm">Set PIN</button>
      </form>`;
    const deleteBtn = `<form action="${escapeHtml(`${cleanBaseUrl}/user/delete/${u.id}`)}" method="POST" style="display:inline;">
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
    const deleteBtn = `<form action="${escapeHtml(`${cleanBaseUrl}/permission/delete/${p.id}`)}" method="POST" style="display:inline;">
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
    ? `<form action="${escapeHtml(`${cleanBaseUrl}/logout`)}" method="POST" style="display:inline;">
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
  <link rel="stylesheet" href="${escapeHtml(`${cleanBaseUrl}/styles/admin.css`)}">
</head>
<body>
  <div class="admin-header">
    <div class="admin-logo">
      KINDLE SHELF<span class="admin-logo-sub">Server Console</span>
    </div>
    <div>
      <a href="https://ko-fi.com/comicsnow" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="display:inline-flex; align-items:center; gap:6px; margin-right:10px; background:#FF5E5B; border-color:#FF5E5B; color:#fff;"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.881 8.948c-.773-4.085-4.859-4.593-4.859-4.593H.723c-.604 0-.679.798-.679.798s-.082 7.324-.022 11.822c.164 2.424 2.586 2.672 2.586 2.672s8.267-.023 11.966-.049c2.438-.426 2.683-2.566 2.658-3.734 4.352.24 7.422-2.831 6.649-6.916zm-11.062 3.511c-1.246 1.453-4.011 3.976-4.011 3.976s-.121.119-.31.023c-.076-.057-.108-.09-.108-.09-.443-.441-3.368-3.049-4.034-3.954-.709-.965-1.041-2.7-.091-3.71.951-1.01 3.005-1.086 4.363.407 0 0 1.565-1.782 3.468-.963 1.904.82 1.832 3.011.723 4.311zm6.173.478c-.928.116-1.682.028-1.682.028V7.284h1.77s1.971.551 1.971 2.638c0 1.913-.985 2.667-2.059 3.015z"/></svg>Support on Ko-fi</a>
      <a href="${escapeHtml(portalUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-secondary btn-sm" style="display:inline-block; margin-right:10px;">🏠 User Portal (Port ${escapeHtml(userPort)})</a>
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
        <form action="${escapeHtml(`${cleanBaseUrl}/scan`)}" method="POST" style="display:inline;">
          ${csrfInput}
          <button type="submit" class="btn btn-primary" ${isScanning ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>
            ${isScanning ? 'Scanning Library...' : '🔄 Run Background Scan Now'}
          </button>
        </form>
      </div>

      <div style="margin-top: 20px; border-top: 1px solid rgba(139, 92, 246, 0.15); padding-top: 20px;">
        <h4 style="margin: 0 0 10px 0; color: #c084fc; font-size: 15px;">⏰ Auto-Scan Schedule</h4>
        <form action="${escapeHtml(`${cleanBaseUrl}/scan/schedule`)}" method="POST" style="display: flex; flex-wrap: wrap; gap: 15px; align-items: flex-end;">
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
          <form action="${escapeHtml(`${cleanBaseUrl}/user/add`)}" method="POST">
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
          <form action="${escapeHtml(`${cleanBaseUrl}/permission/add`)}" method="POST">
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
