const fs = require('fs');
const { FORMAT_PRIORITY } = require('../formats');

// Security helper: checks recursively if a subdir matches an allowed folder path (case-sensitive)
function isPathAllowed(currentSubdir, allowedFolders) {
  if (allowedFolders.includes('')) return true; // root access allowed

  const normalizedCurrent = currentSubdir.replace(/\\/g, '/');
  for (const folder of allowedFolders) {
    const normalizedAllowed = folder.replace(/\\/g, '/');
    if (normalizedCurrent === normalizedAllowed ||
        normalizedCurrent.startsWith(normalizedAllowed + '/')) {
      return true;
    }
  }
  return false;
}

// Group books by (parentDir, base filename), preferring EPUB metadata and prioritizing Kindle formats
function groupBooks(books) {
  const groups = new Map();
  const sortedBooks = [...books].sort((a, b) => {
    if (a.fileExtension.toLowerCase() === '.epub') return -1;
    if (b.fileExtension.toLowerCase() === '.epub') return 1;
    return 0;
  });

  for (const book of sortedBooks) {
    const baseName = book.fileName.replace(/\.[^/.]+$/, '');
    const key = `${book.parentDir || ''}\0${baseName}`;
    const bookDate = Number(book.scannedAt || book.mtime || 0);
    let group = groups.get(key);
    if (!group) {
      group = {
        title: book.title,
        author: book.author,
        coverPath: book.coverPath,
        parentDir: book.parentDir,
        addedAt: bookDate,
        formats: []
      };
      groups.set(key, group);
    } else if (bookDate > group.addedAt) {
      group.addedAt = bookDate;
    }
    group.formats.push({
      id: book.id,
      fileExtension: book.fileExtension,
      fileSize: book.fileSize
    });
  }

  return Array.from(groups.values()).map((group) => {
    group.formats.sort((a, b) => {
      const pa = FORMAT_PRIORITY[a.fileExtension.toLowerCase()] || 99;
      const pb = FORMAT_PRIORITY[b.fileExtension.toLowerCase()] || 99;
      return pa - pb;
    });
    return group;
  });
}

function paginateItems(items, page, limit = 12) {
  const totalPages = Math.ceil(items.length / limit) || 1;
  const safePage = Math.min(page, totalPages);
  const startIndex = (safePage - 1) * limit;
  return {
    items: items.slice(startIndex, startIndex + limit),
    page: safePage,
    totalPages
  };
}

function listSubdirs(physicalPath) {
  try {
    const entries = fs.readdirSync(physicalPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  } catch (readErr) {
    console.error(`Failed to read path ${physicalPath}:`, readErr);
    return [];
  }
}

module.exports = {
  isPathAllowed,
  groupBooks,
  paginateItems,
  listSubdirs
};
