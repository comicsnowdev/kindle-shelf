const path = require('path');

// Helper to format file size
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Shell layout for E-Ink Kindle pages, relocatable via cleanBaseUrl
function renderLayout(title, content, libraryName = 'Kindle Shelf', cleanBaseUrl = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} - ${libraryName}</title>
  <link rel="stylesheet" href="${cleanBaseUrl}/styles/kindle.css">
</head>
<body>
  <div class="header">
    <div class="logo">
      <a href="${cleanBaseUrl}/">${libraryName}</a>
    </div>
  </div>

  <div class="container">
    ${content}
  </div>

  <div class="footer">
    <p>Powered by Kindle Shelf — E-Ink Bookshelf Interface</p>
  </div>
</body>
</html>`;
}

// User-facing E-Ink folder view, with subfolder support
function renderFolderView(options) {
  const {
    libraryName,
    currentSubdir,
    subdirs,
    books,
    page,
    totalPages,
    isScanning,
    baseUrl = ''
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  let contentHtml = '';

  if (isScanning) {
    contentHtml += `
      <div class="banner info-banner">
        <strong>Scanning Library...</strong> The server is actively updating. Refresh in a moment to see new books.
      </div>
    `;
  }

  contentHtml += `
    <div class="search-box">
      <form action="${cleanBaseUrl}/search" method="GET">
        <input type="text" name="q" placeholder="Search books, authors..." value="" class="search-input" required autocomplete="off">
        <button type="submit" class="search-btn">Search</button>
      </form>
    </div>
  `;

  contentHtml += `<div class="breadcrumbs">`;
  contentHtml += `<a href="${cleanBaseUrl}/">🏠 Home</a>`;
  if (currentSubdir) {
    const parts = currentSubdir.split('/').filter(Boolean);
    let cumulative = '';
    for (let i = 0; i < parts.length; i++) {
      cumulative = cumulative ? `${cumulative}/${parts[i]}` : parts[i];
      contentHtml += ` <span class="bc-sep">&gt;</span> <a href="${cleanBaseUrl}/browse/${encodeURIComponent(cumulative)}">${parts[i]}</a>`;
    }
  }
  contentHtml += `</div>`;

  if (subdirs.length > 0) {
    contentHtml += `<h2>📁 Subfolders</h2>`;
    contentHtml += `<div class="folder-list">`;
    for (const folder of subdirs) {
      const folderPath = currentSubdir ? `${currentSubdir}/${folder}` : folder;
      contentHtml += `
        <a href="${cleanBaseUrl}/browse/${encodeURIComponent(folderPath)}" class="folder-row">
          <span class="folder-icon">📁</span>
          <span class="folder-name">${folder}</span>
        </a>
      `;
    }
    contentHtml += `</div>`;
  }

  contentHtml += `<h2>📚 Books &amp; Comics</h2>`;
  if (books.length === 0) {
    contentHtml += `
      <div class="empty-state">
        <p>No books found in this folder.</p>
      </div>
    `;
  } else {
    contentHtml += `<div class="books-grid">`;
    for (const book of books) {
      const formatBadge = book.fileExtension.replace('.', '').toUpperCase();
      const isCompatible = ['.epub', '.mobi', '.azw', '.azw3', '.prc'].includes(book.fileExtension.toLowerCase());
      const actionButton = isCompatible
        ? `<a href="${cleanBaseUrl}/download/${book.id}" class="download-btn">📥 Download</a>`
        : `<div class="incompatible-badge">⚠️ Not compatible with Kindle</div>`;
      
      contentHtml += `
        <div class="book-card">
          <div class="book-cover-container">
            <img src="${cleanBaseUrl}${book.coverPath}" alt="Cover of ${book.title}" class="book-cover" loading="lazy">
          </div>
          <div class="book-info">
            <h3 class="book-title">${book.title}</h3>
            <p class="book-author">${book.author}</p>
            <p class="book-meta">${formatBadge} • ${formatBytes(book.fileSize)}</p>
            ${actionButton}
          </div>
        </div>
      `;
    }
    contentHtml += `</div>`;

    if (totalPages > 1) {
      contentHtml += `<div class="pagination">`;
      if (page > 1) {
        const prevUrl = currentSubdir 
          ? `${cleanBaseUrl}/browse/${encodeURIComponent(currentSubdir)}?p=${page - 1}` 
          : `${cleanBaseUrl}/?p=${page - 1}`;
        contentHtml += `<a href="${prevUrl}" class="page-btn">&lt;&lt; Previous Page</a>`;
      } else {
        contentHtml += `<span class="page-btn disabled">&lt;&lt; Previous Page</span>`;
      }
      
      contentHtml += `<span class="page-indicator">Page ${page} of ${totalPages}</span>`;
      
      if (page < totalPages) {
        const nextUrl = currentSubdir 
          ? `${cleanBaseUrl}/browse/${encodeURIComponent(currentSubdir)}?p=${page + 1}` 
          : `${cleanBaseUrl}/?p=${page + 1}`;
        contentHtml += `<a href="${nextUrl}" class="page-btn">Next Page &gt;&gt;</a>`;
      } else {
        contentHtml += `<span class="page-btn disabled">Next Page &gt;&gt;</span>`;
      }
      contentHtml += `</div>`;
    }
  }

  return renderLayout(currentSubdir ? currentSubdir : 'Library Root', contentHtml, libraryName, cleanBaseUrl);
}

// User-facing E-Ink search view, relocatable via cleanBaseUrl
function renderSearchView(options) {
  const {
    libraryName,
    query,
    books,
    page,
    totalPages,
    baseUrl = ''
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  let contentHtml = '';

  contentHtml += `
    <div class="breadcrumbs">
      <a href="${cleanBaseUrl}/">🏠 Home</a> <span class="bc-sep">&gt;</span> <strong>Search Results</strong>
    </div>
  `;

  contentHtml += `<h2>🔍 Search Results for: <em>${query}</em></h2>`;

  if (books.length === 0) {
    contentHtml += `
      <div class="empty-state">
        <p>No books match your query. Try searching for something else.</p>
        <div style="margin-top: 15px;">
          <a href="${cleanBaseUrl}/" class="nav-btn">Back to Library Root</a>
        </div>
      </div>
    `;
  } else {
    contentHtml += `<div class="books-grid">`;
    for (const book of books) {
      const formatBadge = book.fileExtension.replace('.', '').toUpperCase();
      const isCompatible = ['.epub', '.mobi', '.azw', '.azw3', '.prc'].includes(book.fileExtension.toLowerCase());
      const actionButton = isCompatible
        ? `<a href="${cleanBaseUrl}/download/${book.id}" class="download-btn">📥 Download</a>`
        : `<div class="incompatible-badge">⚠️ Not compatible with Kindle</div>`;
      
      contentHtml += `
        <div class="book-card">
          <div class="book-cover-container">
            <img src="${cleanBaseUrl}${book.coverPath}" alt="Cover of ${book.title}" class="book-cover" loading="lazy">
          </div>
          <div class="book-info">
            <h3 class="book-title">${book.title}</h3>
            <p class="book-author">${book.author}</p>
            <p class="book-meta">${formatBadge} • ${formatBytes(book.fileSize)}</p>
            <p class="book-folder">📁 Location: ${book.parentDir ? book.parentDir : 'Library Root'}</p>
            ${actionButton}
          </div>
        </div>
      `;
    }
    contentHtml += `</div>`;

    if (totalPages > 1) {
      contentHtml += `<div class="pagination">`;
      if (page > 1) {
        contentHtml += `<a href="${cleanBaseUrl}/search?q=${encodeURIComponent(query)}&p=${page - 1}" class="page-btn">&lt;&lt; Previous Page</a>`;
      } else {
        contentHtml += `<span class="page-btn disabled">&lt;&lt; Previous Page</span>`;
      }
      
      contentHtml += `<span class="page-indicator">Page ${page} of ${totalPages}</span>`;
      
      if (page < totalPages) {
        contentHtml += `<a href="${cleanBaseUrl}/search?q=${encodeURIComponent(query)}&p=${page + 1}" class="page-btn">Next Page &gt;&gt;</a>`;
      } else {
        contentHtml += `<span class="page-btn disabled">Next Page &gt;&gt;</span>`;
      }
      contentHtml += `</div>`;
    }
  }

  return renderLayout(`Search: "${query}"`, contentHtml, libraryName, cleanBaseUrl);
}

// PREMIUM modern "Comics Now!" styled admin control panel (runs on 7979), relocatable
function renderAdminView(options) {
  const {
    libraryName,
    users,
    permissions,
    availableFolders,
    isScanning,
    error,
    success,
    baseUrl = ''
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  let alertBanner = '';
  if (error) {
    alertBanner = `<div class="banner error-banner">${error}</div>`;
  } else if (success) {
    alertBanner = `<div class="banner success-banner">${success}</div>`;
  }

  const userOptions = users.map(u => `<option value="${u.id}">${u.username} (Port ${u.port})</option>`).join('');
  
  // Folder options for dropdown, including root "/"
  const folderOptions = [`<option value="/">Entire Library Root (/)</option>`]
    .concat(availableFolders.map(f => `<option value="${f}">${f}</option>`))
    .join('');

  // Rows of Users table
  const userRows = users.map(u => {
    const isDefault = u.port === 8080;
    const deleteBtn = isDefault 
      ? `<span class="badge-default">System User</span>`
      : `<form action="${cleanBaseUrl}/user/delete/${u.id}" method="POST" style="display:inline;" onsubmit="return confirm('Delete this user? All their ports will close and folder permissions will be removed.')">
           <button type="submit" class="btn btn-danger btn-sm">Delete</button>
         </form>`;
    return `
      <tr>
        <td><strong>${u.username}</strong></td>
        <td><code class="port-code">:${u.port}</code></td>
        <td class="action-cell">${deleteBtn}</td>
      </tr>
    `;
  }).join('');

  // Rows of Permissions table
  const permissionRows = permissions.map(p => {
    const isDefaultRoot = p.username === 'User 1' && p.allowedFolder === '';
    const folderLabel = p.allowedFolder === '' ? 'Entire Library Root (/)' : `📁 ${p.allowedFolder}`;
    const deleteBtn = isDefaultRoot
      ? `<span class="badge-default">Mandatory Root</span>`
      : `<form action="${cleanBaseUrl}/permission/delete/${p.id}" method="POST" style="display:inline;">
           <button type="submit" class="btn btn-danger btn-sm">Revoke</button>
         </form>`;
    return `
      <tr>
        <td><strong>${p.username}</strong></td>
        <td><span class="folder-badge">${folderLabel}</span></td>
        <td class="action-cell">${deleteBtn}</td>
      </tr>
    `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Admin Panel - ${libraryName}</title>
  <style>
    /* "Comics Now!" Inspired Deep Slate-Purple Dark Theme */
    body {
      background-color: #0d0b14;
      color: #e2e8f0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 0;
      line-height: 1.5;
    }
    
    a {
      color: #a78bfa;
      text-decoration: none;
    }
    a:hover {
      text-decoration: underline;
    }

    .admin-header {
      background: linear-gradient(135deg, #1e1b29, #141124);
      border-bottom: 2px solid #312e81;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    
    .admin-logo {
      font-size: 1.5rem;
      font-weight: 800;
      background: linear-gradient(135deg, #c084fc, #6366f1);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    
    .admin-logo-sub {
      font-size: 0.9rem;
      color: #94a3b8;
      font-weight: 400;
      margin-left: 10px;
    }

    .admin-container {
      max-width: 1200px;
      margin: 30px auto;
      padding: 0 20px;
    }

    .grid-layout {
      display: grid;
      grid-template-columns: 1fr;
      gap: 30px;
    }
    @media screen and (min-width: 900px) {
      .grid-layout {
        grid-template-columns: 3fr 2fr;
      }
    }

    /* Glassmorphic Cards styling */
    .card {
      background: rgba(30, 27, 41, 0.6);
      backdrop-filter: blur(10px);
      border: 1px solid rgba(139, 92, 246, 0.15);
      border-radius: 12px;
      padding: 24px;
      margin-bottom: 30px;
      box-shadow: 0 10px 25px -5px rgba(0,0,0,0.4);
    }
    
    .card-title {
      font-size: 1.25rem;
      font-weight: bold;
      color: #f3e8ff;
      margin-top: 0;
      margin-bottom: 20px;
      border-bottom: 1px solid rgba(139, 92, 246, 0.15);
      padding-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    /* Vibrant Purple UI Forms */
    .form-group {
      margin-bottom: 18px;
    }
    
    label {
      display: block;
      font-size: 0.875rem;
      font-weight: 600;
      color: #c084fc;
      margin-bottom: 6px;
    }
    
    input[type="text"], input[type="number"], select {
      width: 100%;
      background: #14121e;
      border: 1px solid #4c1d95;
      border-radius: 8px;
      color: #e2e8f0;
      padding: 10px 14px;
      font-size: 15px;
      box-sizing: border-box;
    }
    input[type="text"]:focus, input[type="number"]:focus, select:focus {
      outline: none;
      border-color: #a78bfa;
      box-shadow: 0 0 0 2px rgba(167, 139, 250, 0.2);
    }

    /* Slick Custom Buttons */
    .btn {
      display: inline-block;
      font-weight: 600;
      text-align: center;
      vertical-align: middle;
      cursor: pointer;
      padding: 10px 20px;
      font-size: 14px;
      border-radius: 8px;
      border: none;
      transition: all 0.2s ease-in-out;
    }
    
    .btn-primary {
      background: linear-gradient(135deg, #7c3aed, #4f46e5);
      color: white;
    }
    .btn-primary:hover {
      box-shadow: 0 0 15px rgba(124, 58, 237, 0.5);
      transform: translateY(-1px);
    }
    
    .btn-secondary {
      background: #312e81;
      color: #e2e8f0;
      border: 1px solid #4338ca;
    }
    .btn-secondary:hover {
      background: #3730a3;
    }
    
    .btn-danger {
      background: #dc2626;
      color: white;
    }
    .btn-danger:hover {
      background: #b91c1c;
    }
    
    .btn-sm {
      padding: 6px 12px;
      font-size: 12px;
      border-radius: 6px;
    }

    /* Elegant Custom Tables */
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 10px;
    }
    
    th {
      text-align: left;
      color: #c084fc;
      font-weight: bold;
      border-bottom: 2px solid #4c1d95;
      padding: 12px 10px;
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    
    td {
      padding: 12px 10px;
      border-bottom: 1px solid rgba(139, 92, 246, 0.1);
      font-size: 14px;
    }
    
    tr:hover td {
      background: rgba(255,255,255,0.02);
    }

    .action-cell {
      text-align: right;
      width: 120px;
    }
    
    .port-code {
      background: #1e1b4b;
      color: #818cf8;
      padding: 3px 8px;
      border-radius: 4px;
      font-family: monospace;
      font-weight: bold;
      border: 1px solid #3730a3;
    }

    .folder-badge {
      background: #14121e;
      border: 1px solid #4c1d95;
      color: #c084fc;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 13px;
    }

    .badge-default {
      background: #334155;
      color: #94a3b8;
      padding: 3px 8px;
      border-radius: 4px;
      font-size: 11px;
      font-weight: bold;
    }

    /* Status Notifications Banners */
    .banner {
      border-radius: 8px;
      padding: 15px;
      margin-bottom: 25px;
      font-weight: 600;
      font-size: 14px;
    }
    
    .error-banner {
      background-color: rgba(220, 38, 38, 0.2);
      border: 2px solid #dc2626;
      color: #fecaca;
    }
    
    .success-banner {
      background-color: rgba(16, 185, 129, 0.2);
      border: 2px solid #10b981;
      color: #a7f3d0;
    }

    .status-text {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: bold;
      margin-left: 10px;
    }
    
    .status-idle {
      background-color: rgba(16, 185, 129, 0.2);
      border: 1px solid #10b981;
      color: #34d399;
    }
    
    .status-scanning {
      background-color: rgba(245, 158, 11, 0.2);
      border: 1px solid #f59e0b;
      color: #fbbf24;
      animation: pulse 2s infinite;
    }
    
    @keyframes pulse {
      0% { opacity: 0.6; }
      50% { opacity: 1; }
      100% { opacity: 0.6; }
    }
  </style>
</head>
<body>
  <div class="admin-header">
    <div class="admin-logo">
      KINDLE SHELF<span class="admin-logo-sub">Server Console</span>
    </div>
    <div>
      <a href="http://localhost:8080${cleanBaseUrl}" target="_blank" class="btn btn-secondary btn-sm" style="display:inline-block; margin-right:10px;">🏠 User Portal (Port 8080)</a>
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
          <button type="submit" class="btn btn-primary" ${isScanning ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>
            ${isScanning ? 'Scanning Library...' : '🔄 Run Background Scan Now'}
          </button>
        </form>
      </div>
    </div>

    <div class="grid-layout">
      <!-- Left side: Tables for User List and Permissions -->
      <div>
        <div class="card">
          <div class="card-title">👥 Active Server Ports (User Accounts)</div>
          <table>
            <thead>
              <tr>
                <th>Username</th>
                <th>Port Number</th>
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

      <!-- Right side: Add User & Grant Permissions forms -->
      <div>
        <div class="card">
          <div class="card-title">➕ Add New Port Listener (User)</div>
          <form action="${cleanBaseUrl}/user/add" method="POST">
            <div class="form-group">
              <label for="username">User Name / Description</label>
              <input type="text" id="username" name="username" placeholder="e.g. Kids, Guest Books, Crossovers" required autocomplete="off">
            </div>
            <div class="form-group">
              <label for="port">Port Number</label>
              <input type="number" id="port" name="port" placeholder="e.g. 8081" min="1024" max="65535" required>
              <p style="color:#94a3b8; font-size:11px; margin:5px 0 0 0;">Each user runs as an isolated server on this port. Do not reuse existing system ports.</p>
            </div>
            <button type="submit" class="btn btn-primary">Create User Listener</button>
          </form>
        </div>

        <div class="card">
          <div class="card-title">🔑 Grant Folder Permission</div>
          <form action="${cleanBaseUrl}/permission/add" method="POST">
            <div class="form-group">
              <label for="userId">Select User Port</label>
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
  renderFolderView,
  renderSearchView,
  renderAdminView
};
