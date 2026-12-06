// Helpers for server-side sorting, file-type filtering, URL query preservation,
// and zero-JS e-ink filter controls.

const SORT_OPTIONS = [
  { value: 'name', label: 'Name (A-Z)' },
  { value: 'date', label: 'Date Added' },
  { value: 'author', label: 'Author (A-Z)' }
];

const SORT_ALIASES = {
  name: 'name',
  title: 'name',
  date: 'date',
  date_added: 'date',
  newest: 'date',
  author: 'author'
};

const VALID_TYPES = ['epub', 'pdf', 'mobi', 'azw3', 'cbz', 'cbr', 'azw', 'prc'];
const DEFAULT_VISIBLE_TYPES = ['epub', 'pdf', 'mobi', 'azw3', 'cbz'];

function escapeHtml(str) {
  if (typeof str !== 'string') {
    if (str === null || str === undefined) return '';
    str = String(str);
  }
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function normalizeSort(rawSort) {
  if (typeof rawSort !== 'string') return 'name';
  const cleaned = rawSort.trim().toLowerCase();
  return SORT_ALIASES[cleaned] || 'name';
}

function normalizeType(rawType) {
  if (typeof rawType !== 'string') return 'all';
  const cleaned = rawType.trim().toLowerCase().replace(/^\./, '');
  if (VALID_TYPES.includes(cleaned)) return cleaned;
  return 'all';
}

function normalizePage(rawPage) {
  if (typeof rawPage !== 'string' && typeof rawPage !== 'number') return 1;
  const parsed = parseInt(rawPage, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function getOrderByClause(rawSort) {
  const sort = normalizeSort(rawSort);
  if (sort === 'date') {
    return 'COALESCE(scannedAt, mtime, 0) DESC, title COLLATE NOCASE ASC';
  }
  if (sort === 'author') {
    return "CASE WHEN author IS NULL OR TRIM(author) = '' THEN 1 ELSE 0 END ASC, author COLLATE NOCASE ASC, title COLLATE NOCASE ASC";
  }
  return 'title COLLATE NOCASE ASC, author COLLATE NOCASE ASC';
}

function buildQueryParams({ query, sort, type, page }) {
  const params = [];
  if (typeof query === 'string' && query.length > 0) {
    params.push(`q=${encodeURIComponent(query)}`);
  }
  const normSort = normalizeSort(sort);
  if (normSort !== 'name') {
    params.push(`sort=${encodeURIComponent(normSort)}`);
  }
  const normType = normalizeType(type);
  if (normType !== 'all') {
    params.push(`type=${encodeURIComponent(normType)}`);
  }
  const normPage = normalizePage(page);
  if (normPage > 1) {
    params.push(`p=${normPage}`);
  }
  return params.length > 0 ? `?${params.join('&')}` : '';
}

function encodePathSegments(subdir) {
  return String(subdir)
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildBrowseUrl({ baseUrl = '', subdir = '', sort = 'name', type = 'all', page = 1 }) {
  const cleanBase = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
  const encodedSubdir = typeof subdir === 'string' ? encodePathSegments(subdir) : '';
  const pathPart = encodedSubdir
    ? `${cleanBase}/browse/${encodedSubdir}`
    : `${cleanBase}/`;
  return `${pathPart}${buildQueryParams({ sort, type, page })}`;
}

function buildSearchUrl({ baseUrl = '', query = '', sort = 'name', type = 'all', page = 1 }) {
  const cleanBase = typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : '';
  return `${cleanBase}/search${buildQueryParams({ query, sort, type, page })}`;
}

function filterBooksByType(books, rawType) {
  const normType = normalizeType(rawType);
  if (normType === 'all') return books;
  const targetExt = `.${normType}`;
  return books.filter(
    (book) => typeof book.fileExtension === 'string' && book.fileExtension.toLowerCase() === targetExt
  );
}

function extractAvailableTypes(books) {
  const found = new Set();
  for (const book of books) {
    if (typeof book.fileExtension === 'string') {
      const norm = normalizeType(book.fileExtension);
      if (norm !== 'all') found.add(norm);
    }
  }
  return Array.from(found).sort();
}

function compareText(a, b) {
  return (a || '').localeCompare(b || '', undefined, { sensitivity: 'base' });
}

function sortBookGroups(groups, rawSort) {
  const sort = normalizeSort(rawSort);
  const copy = [...groups];

  copy.sort((a, b) => {
    if (sort === 'date') {
      const dateA = Number(a.addedAt ?? a.scannedAt ?? a.mtime ?? 0);
      const dateB = Number(b.addedAt ?? b.scannedAt ?? b.mtime ?? 0);
      if (dateB !== dateA) return dateB - dateA;
      return compareText(a.title, b.title);
    }

    if (sort === 'author') {
      const authA = (a.author || '').trim();
      const authB = (b.author || '').trim();
      if (!authA && authB) return 1;
      if (authA && !authB) return -1;
      const cmp = compareText(authA, authB);
      if (cmp !== 0) return cmp;
      return compareText(a.title, b.title);
    }

    const titleCmp = compareText(a.title, b.title);
    if (titleCmp !== 0) return titleCmp;
    return compareText(a.author, b.author);
  });

  return copy;
}

function renderHiddenFilterInputs({ sort = 'name', type = 'all' }) {
  const normSort = normalizeSort(sort);
  const normType = normalizeType(type);
  let html = '';
  if (normSort !== 'name') {
    html += `<input type="hidden" name="sort" value="${escapeHtml(normSort)}">`;
  }
  if (normType !== 'all') {
    html += `<input type="hidden" name="type" value="${escapeHtml(normType)}">`;
  }
  return html;
}

function renderFilterBar(options) {
  const {
    mode = 'browse',
    baseUrl = '',
    subdir = '',
    query = '',
    sort = 'name',
    type = 'all',
    availableTypes = null
  } = options;

  const activeSort = normalizeSort(sort);
  const activeType = normalizeType(type);

  const buildUrl = (nextSort, nextType) => {
    if (mode === 'search') {
      return buildSearchUrl({ baseUrl, query, sort: nextSort, type: nextType, page: 1 });
    }
    return buildBrowseUrl({ baseUrl, subdir, sort: nextSort, type: nextType, page: 1 });
  };

  // Determine which format pills to show
  const baseTypes = Array.isArray(availableTypes) && availableTypes.length > 0
    ? availableTypes
    : DEFAULT_VISIBLE_TYPES;
  const typeSet = new Set(baseTypes.map(normalizeType).filter((t) => t !== 'all'));
  if (activeType !== 'all') {
    typeSet.add(activeType);
  }
  const typeList = ['all', ...Array.from(typeSet).sort()];

  const sortPills = SORT_OPTIONS.map((opt) => {
    const isActive = opt.value === activeSort;
    const cls = isActive ? 'filter-pill active' : 'filter-pill';
    const href = escapeHtml(buildUrl(opt.value, activeType));
    return `<a href="${href}" class="${cls}">${escapeHtml(opt.label)}</a>`;
  }).join(' ');

  const typePills = typeList.map((t) => {
    const isActive = t === activeType;
    const cls = isActive ? 'filter-pill active' : 'filter-pill';
    const label = t === 'all' ? 'All' : t.toUpperCase();
    const href = escapeHtml(buildUrl(activeSort, t));
    return `<a href="${href}" class="${cls}">${escapeHtml(label)}</a>`;
  }).join(' ');

  return `
    <div class="controls-bar">
      <div class="control-group">
        <span class="control-label">Sort:</span>
        <span class="control-pills">${sortPills}</span>
      </div>
      <div class="control-group">
        <span class="control-label">Format:</span>
        <span class="control-pills">${typePills}</span>
      </div>
    </div>
  `;
}

module.exports = {
  SORT_OPTIONS,
  VALID_TYPES,
  DEFAULT_VISIBLE_TYPES,
  normalizeSort,
  normalizeType,
  normalizePage,
  getOrderByClause,
  buildBrowseUrl,
  buildSearchUrl,
  filterBooksByType,
  extractAvailableTypes,
  sortBookGroups,
  renderHiddenFilterInputs,
  renderFilterBar
};
