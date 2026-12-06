const { escapeHtml } = require('../htmlUtils');
const { renderLayout } = require('./layout');
const {
  renderSearchBox,
  renderBreadcrumbs,
  renderSubfolders,
  renderBooksGrid,
  renderPagination
} = require('./partials');
const {
  normalizeSort,
  normalizeType,
  buildBrowseUrl,
  buildSearchUrl,
  renderFilterBar
} = require('../../browseHelpers');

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
    baseUrl = '',
    sort = 'name',
    type = 'all',
    availableTypes = null,
    username = null,
    showLogout = false,
    csrfToken = '',
    signDownload = null,
    device = 'desktop',
    allowPdfDownloads = true
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const activeSort = normalizeSort(sort);
  const activeType = normalizeType(type);
  let contentHtml = '';

  if (isScanning) {
    contentHtml += `
      <div class="banner info-banner">
        <strong>Scanning Library...</strong> The server is actively updating. Refresh in a moment to see new books.
      </div>
    `;
  }

  contentHtml += renderSearchBox({ baseUrl: cleanBaseUrl, query: '', sort: activeSort, type: activeType });
  contentHtml += renderBreadcrumbs({ baseUrl: cleanBaseUrl, currentSubdir, sort: activeSort, type: activeType });
  contentHtml += renderSubfolders({ subdirs, currentSubdir, baseUrl: cleanBaseUrl, sort: activeSort, type: activeType });
  const hasSubfoldersOnly = subdirs.length > 0 && books.length === 0 && activeType === 'all';
  if (!hasSubfoldersOnly) {
    contentHtml += renderFilterBar({
      mode: 'browse',
      baseUrl: cleanBaseUrl,
      subdir: currentSubdir,
      sort: activeSort,
      type: activeType,
      availableTypes
    });
  }

  if (books.length === 0) {
    if (!hasSubfoldersOnly) {
      const clearFilterUrl = escapeHtml(buildBrowseUrl({
        baseUrl: cleanBaseUrl,
        subdir: currentSubdir,
        sort: activeSort,
        type: 'all',
        page: 1
      }));
      contentHtml += `
        <div class="empty-state">
          <p>${activeType !== 'all' ? `No ${escapeHtml(activeType.toUpperCase())} books found in this folder.` : 'No books found in this folder.'}</p>
          ${activeType !== 'all' ? `<div style="margin-top: 12px;"><a href="${clearFilterUrl}" class="nav-btn">Show All Formats</a></div>` : ''}
        </div>
      `;
    }
  } else {
    contentHtml += renderBooksGrid(books, cleanBaseUrl, {
      showLocation: false,
      signDownload,
      device,
      allowPdfDownloads
    });
    contentHtml += renderPagination({
      page,
      totalPages,
      buildPageUrl: (nextPage) => buildBrowseUrl({
        baseUrl: cleanBaseUrl,
        subdir: currentSubdir,
        sort: activeSort,
        type: activeType,
        page: nextPage
      })
    });
  }

  return renderLayout(currentSubdir ? currentSubdir : 'Library Root', contentHtml, libraryName, cleanBaseUrl, { username, showLogout, csrfToken });
}

// User-facing E-Ink search view, relocatable via cleanBaseUrl
function renderSearchView(options) {
  const {
    libraryName,
    query,
    books,
    page,
    totalPages,
    baseUrl = '',
    sort = 'name',
    type = 'all',
    availableTypes = null,
    username = null,
    showLogout = false,
    csrfToken = '',
    signDownload = null,
    device = 'desktop',
    allowPdfDownloads = true
  } = options;

  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const activeSort = normalizeSort(sort);
  const activeType = normalizeType(type);
  let contentHtml = '';

  contentHtml += renderSearchBox({ baseUrl: cleanBaseUrl, query, sort: activeSort, type: activeType });
  contentHtml += `
    <div class="breadcrumbs">
      <a href="${escapeHtml(`${cleanBaseUrl}/`)}">🏠 Home</a> <span class="bc-sep">&gt;</span> <strong>Search Results</strong>
    </div>
  `;

  contentHtml += `<h2>🔍 Search Results for: <em>${escapeHtml(query)}</em></h2>`;
  contentHtml += renderFilterBar({
    mode: 'search',
    baseUrl: cleanBaseUrl,
    query,
    sort: activeSort,
    type: activeType,
    availableTypes
  });

  if (books.length === 0) {
    const clearFilterUrl = escapeHtml(buildSearchUrl({
      baseUrl: cleanBaseUrl,
      query,
      sort: activeSort,
      type: 'all',
      page: 1
    }));
    contentHtml += `
      <div class="empty-state">
        <p>${activeType !== 'all' ? `No ${escapeHtml(activeType.toUpperCase())} books match your query.` : 'No books match your query. Try searching for something else.'}</p>
        <div style="margin-top: 15px;">
          ${activeType !== 'all' ? `<a href="${clearFilterUrl}" class="nav-btn" style="margin-right: 8px;">Show All Formats</a>` : ''}
          <a href="${escapeHtml(`${cleanBaseUrl}/`)}" class="nav-btn">Back to Library Root</a>
        </div>
      </div>
    `;
  } else {
    contentHtml += renderBooksGrid(books, cleanBaseUrl, {
      showLocation: true,
      signDownload,
      device,
      allowPdfDownloads
    });
    contentHtml += renderPagination({
      page,
      totalPages,
      buildPageUrl: (nextPage) => buildSearchUrl({
        baseUrl: cleanBaseUrl,
        query,
        sort: activeSort,
        type: activeType,
        page: nextPage
      })
    });
  }

  return renderLayout(`Search: "${query}"`, contentHtml, libraryName, cleanBaseUrl, { username, showLogout, csrfToken });
}

// Zero-JS E-Ink login view
function renderLoginView({ libraryName, baseUrl = '', error = null, username = '', csrfToken = '' }) {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const errHtml = error
    ? `<div class="banner error-banner">${escapeHtml(error)}</div>`
    : '';
  const contentHtml = `
    <div class="login-box">
      <h2 style="margin-top:0;">Sign In</h2>
      ${errHtml}
      <form action="${escapeHtml(`${cleanBaseUrl}/login`)}" method="POST">
        <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}">
        <div class="login-field">
          <label for="username">Username</label>
          <input type="text" id="username" name="username" value="${escapeHtml(username)}" class="login-input" required autocomplete="username">
        </div>
        <div class="login-field">
          <label for="pin">PIN / Password</label>
          <input type="password" id="pin" name="pin" class="login-input" required autocomplete="current-password">
        </div>
        <button type="submit" class="login-btn">Sign In</button>
      </form>
    </div>
  `;
  return renderLayout('Sign In', contentHtml, libraryName, cleanBaseUrl);
}

module.exports = {
  renderFolderView,
  renderSearchView,
  renderLoginView
};
