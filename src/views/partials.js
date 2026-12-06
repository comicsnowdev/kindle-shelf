const { escapeHtml, formatBytes } = require('../htmlUtils');
const { isFormatSupportedForDevice } = require('../formats');
const { buildBrowseUrl, renderHiddenFilterInputs } = require('../../browseHelpers');

const DEVICE_LABELS = {
  kindle: 'Kindle',
  kobo: 'Kobo',
  desktop: 'Desktop'
};

function renderSearchBox({ baseUrl = '', query = '', sort = 'name', type = 'all' }) {
  return `
    <div class="search-box">
      <form action="${escapeHtml(`${baseUrl}/search`)}" method="GET">
        <input type="text" name="q" placeholder="Search books, authors..." value="${escapeHtml(query)}" class="search-input" required autocomplete="off">
        ${renderHiddenFilterInputs({ sort, type })}
        <input type="submit" class="search-btn" value="Search">
      </form>
    </div>
  `;
}

function renderBreadcrumbs({ baseUrl = '', currentSubdir = '', sort = 'name', type = 'all' }) {
  const homeUrl = escapeHtml(buildBrowseUrl({ baseUrl, subdir: '', sort, type, page: 1 }));
  let html = `<div class="breadcrumbs"><a href="${homeUrl}">🏠 Home</a>`;

  if (currentSubdir) {
    const parts = currentSubdir.split('/').filter(Boolean);
    let cumulative = '';
    for (let i = 0; i < parts.length; i++) {
      cumulative = cumulative ? `${cumulative}/${parts[i]}` : parts[i];
      const crumbUrl = escapeHtml(buildBrowseUrl({ baseUrl, subdir: cumulative, sort, type, page: 1 }));
      html += ` <span class="bc-sep">&gt;</span> <a href="${crumbUrl}">${escapeHtml(parts[i])}</a>`;
    }
  }

  html += `</div>`;
  return html;
}

function renderSubfolders({ subdirs, currentSubdir, baseUrl, sort, type }) {
  if (!subdirs || subdirs.length === 0) return '';

  let html = `<h2>📁 Subfolders</h2><div class="folder-list">`;
  for (const folder of subdirs) {
    const folderPath = currentSubdir ? `${currentSubdir}/${folder}` : folder;
    const folderUrl = escapeHtml(buildBrowseUrl({ baseUrl, subdir: folderPath, sort, type, page: 1 }));
    html += `
        <a href="${folderUrl}" class="folder-row">
          <span class="folder-icon">📁</span>
          <span class="folder-name">${escapeHtml(folder)}</span>
        </a>
      `;
  }
  html += `</div>`;
  return html;
}

function renderFormatButtons(formats, cleanBaseUrl, signDownload = null, device = 'desktop', allowPdfDownloads = true) {
  let html = '';
  const deviceLabel = DEVICE_LABELS[device] || 'Desktop';
  for (const format of formats) {
    const formatBadge = format.fileExtension.replace('.', '').toUpperCase();
    if (isFormatSupportedForDevice(format.fileExtension, device, { allowPdfDownloads })) {
      const sig = typeof signDownload === 'function' ? signDownload(format.id) : '';
      const encodedId = encodeURIComponent(String(format.id));
      const dlHref = sig
        ? `${cleanBaseUrl}/download/${encodedId}?sig=${encodeURIComponent(sig)}`
        : `${cleanBaseUrl}/download/${encodedId}`;
      html += `
            <div style="margin-top: 8px; border-top: 1px solid #000; padding-top: 4px;">
              <p style="font-family:sans-serif; font-size:11px; font-weight:bold; margin-bottom:4px;">${escapeHtml(formatBadge)} • ${escapeHtml(formatBytes(format.fileSize))}</p>
              <a href="${escapeHtml(dlHref)}" class="download-btn">📥 Download</a>
            </div>
          `;
    } else {
      html += `
            <div style="margin-top: 8px; border-top: 1px solid #eee; padding-top: 4px;">
              <p style="font-family:sans-serif; font-size:11px; font-weight:bold; margin-bottom:4px; color:#666;">${escapeHtml(formatBadge)} • ${escapeHtml(formatBytes(format.fileSize))}</p>
              <div class="incompatible-badge" style="margin-top:0;">⚠️ Not supported on ${escapeHtml(deviceLabel)}</div>
            </div>
          `;
    }
  }
  return html;
}

function renderBookCard(book, cleanBaseUrl, { showLocation = false, signDownload = null, device = 'desktop', allowPdfDownloads = true } = {}) {
  const formatButtonsHtml = renderFormatButtons(book.formats, cleanBaseUrl, signDownload, device, allowPdfDownloads);
  const locationHtml = showLocation
    ? `<p class="book-folder">📁 Location: ${book.parentDir ? escapeHtml(book.parentDir) : 'Library Root'}</p>`
    : '';

  return `
        <div class="book-card">
          <div class="book-cover-container">
            <img src="${escapeHtml(`${cleanBaseUrl}${book.coverPath}`)}" alt="Cover of ${escapeHtml(book.title)}" class="book-cover" loading="lazy">
          </div>
          <div class="book-info">
            <h3 class="book-title">${escapeHtml(book.title)}</h3>
            <p class="book-author">${escapeHtml(book.author)}</p>
            ${locationHtml}
            ${formatButtonsHtml}
          </div>
        </div>
      `;
}

function renderBooksGrid(books, cleanBaseUrl, { showLocation = false, signDownload = null, device = 'desktop', allowPdfDownloads = true } = {}) {
  let html = `<div class="books-grid">`;
  for (const book of books) {
    html += renderBookCard(book, cleanBaseUrl, { showLocation, signDownload, device, allowPdfDownloads });
  }
  html += `</div>`;
  return html;
}

function renderPagination({ page, totalPages, buildPageUrl }) {
  if (totalPages <= 1) return '';

  let html = `<div class="pagination">`;
  if (page > 1) {
    const prevUrl = escapeHtml(buildPageUrl(page - 1));
    html += `<a href="${prevUrl}" class="page-btn">&lt;&lt; Previous Page</a>`;
  } else {
    html += `<span class="page-btn disabled">&lt;&lt; Previous Page</span>`;
  }

  html += `<span class="page-indicator">Page ${page} of ${totalPages}</span>`;

  if (page < totalPages) {
    const nextUrl = escapeHtml(buildPageUrl(page + 1));
    html += `<a href="${nextUrl}" class="page-btn">Next Page &gt;&gt;</a>`;
  } else {
    html += `<span class="page-btn disabled">Next Page &gt;&gt;</span>`;
  }
  html += `</div>`;
  return html;
}

module.exports = {
  renderSearchBox,
  renderBreadcrumbs,
  renderSubfolders,
  renderFormatButtons,
  renderBookCard,
  renderBooksGrid,
  renderPagination
};
