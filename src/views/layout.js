const { escapeHtml } = require('../htmlUtils');

// Shell layout for E-Ink Kindle pages, relocatable via cleanBaseUrl
function renderLayout(title, content, libraryName = 'Kindle Shelf', cleanBaseUrl = '', { username = null, showLogout = false, csrfToken = '' } = {}) {
  const safeTitle = escapeHtml(title);
  const safeLibraryName = escapeHtml(libraryName);
  const safeBase = escapeHtml(cleanBaseUrl);
  const navHtml = showLogout
    ? `<div class="nav-links">
         ${username ? `<span style="font-family:sans-serif; font-size:13px; margin-right:8px;">${escapeHtml(username)}</span>` : ''}
         <form action="${escapeHtml(`${cleanBaseUrl}/logout`)}" method="POST" class="nav-form">
           <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">
           <button type="submit" class="nav-btn">Logout</button>
         </form>
       </div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle} - ${safeLibraryName}</title>
  <link rel="stylesheet" href="${escapeHtml(`${cleanBaseUrl}/styles/kindle.css`)}">
</head>
<body>
  <div class="header">
    <div class="logo">
      <a href="${safeBase}/">${safeLibraryName}</a>
    </div>
    ${navHtml}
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

module.exports = {
  renderLayout
};
