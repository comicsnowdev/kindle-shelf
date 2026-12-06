const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { dbRun, dbGet, dbAll, THUMB_DIR } = require('./db');
const { SUPPORTED_EXTS } = require('./src/formats');
const { CONFIG_PATH } = require('./src/config');
const { MAX_ZIP_ENTRY_BYTES } = require('./src/scanner/zipReader');
const { generateFallbackCover } = require('./src/scanner/coverGenerator');
const {
  extractEpub,
  extractCbz,
  extractPdf,
  parseMobiOrCbr
} = require('./src/scanner/extractors');

let isScanning = false;

// Scan a single file and upsert it into database
async function scanFile(filePath, libraryRoot) {
  const ext = path.extname(filePath).toLowerCase();
  if (!SUPPORTED_EXTS.includes(ext)) return false;

  let stats;
  try {
    stats = fs.statSync(filePath);
  } catch (statErr) {
    console.warn(`Cannot stat file ${filePath}: ${statErr.message}`);
    return false;
  }
  const mtime = stats.mtimeMs;
  const fileSize = stats.size;
  const fileName = path.basename(filePath);

  const id = crypto.createHash('md5').update(filePath).digest('hex');
  const relativePath = path.relative(libraryRoot, filePath);
  const parentDir = path.dirname(relativePath) === '.' ? '' : path.dirname(relativePath);

  const existing = await dbGet('SELECT mtime, coverPath FROM books WHERE id = ?', [id]);
  const destCoverPath = path.join(THUMB_DIR, `${id}.jpg`);

  if (existing && existing.mtime === mtime && fs.existsSync(destCoverPath)) {
    return true;
  }

  console.log(`Scanning: ${relativePath}`);

  let metadata = { title: fileName, author: 'Unknown', hasCover: false };

  try {
    if (ext === '.epub') {
      metadata = await extractEpub(filePath, id, destCoverPath);
    } else if (ext === '.cbz') {
      metadata = await extractCbz(filePath, id, destCoverPath);
    } else if (ext === '.pdf') {
      metadata = await extractPdf(filePath, id, destCoverPath);
    } else {
      metadata = await parseMobiOrCbr(filePath, id, destCoverPath, ext);
    }
  } catch (err) {
    console.error(`Error parsing file ${filePath}:`, err);
    metadata.title = fileName;
    metadata.author = 'Unknown';
    await generateFallbackCover(metadata.title, metadata.author, ext, destCoverPath);
  }

  await dbRun(`
    INSERT OR REPLACE INTO books (
      id, filePath, fileName, fileSize, fileExtension, parentDir, title, author, coverPath, mtime, scannedAt
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    id,
    filePath,
    fileName,
    fileSize,
    ext,
    parentDir,
    metadata.title,
    metadata.author,
    `/thumbnail/${id}`,
    mtime,
    Date.now()
  ]);
  return true;
}

// Recursively traverse directory without blocking the event loop or following symlinks
async function getFilesRecursive(dir, fileList = []) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`Cannot read directory ${dir}: ${err.message}`);
    return fileList;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await getFilesRecursive(fullPath, fileList);
    } else if (entry.isFile()) {
      fileList.push(fullPath);
    }
  }
  return fileList;
}

// Clean up orphaned records for files that were deleted in scanned libraries
async function cleanupOrphanedBooks(activeIds, scannedLibs) {
  if (!scannedLibs || scannedLibs.length === 0) return 0;
  const existingBooks = await dbAll('SELECT id, filePath, coverPath FROM books');
  let removed = 0;
  for (const book of existingBooks) {
    const inScannedLib = scannedLibs.some(
      (lib) => book.filePath && (book.filePath.startsWith(lib + path.sep) || book.filePath === lib)
    );
    if (inScannedLib && !activeIds.has(book.id)) {
      console.log(`Cleaning up deleted file from DB: ${book.id}`);
      await dbRun('DELETE FROM books WHERE id = ?', [book.id]);
      const coverImg = path.join(THUMB_DIR, `${book.id}.jpg`);
      if (fs.existsSync(coverImg)) {
        try {
          fs.unlinkSync(coverImg);
        } catch (unlinkErr) {
          console.warn(`Could not remove orphaned thumbnail ${coverImg}: ${unlinkErr.message}`);
        }
      }
      removed++;
    }
  }
  return removed;
}

// Core library scan trigger
async function scanLibrary() {
  if (isScanning) {
    console.log('Scan is already in progress, skipping scan request.');
    return;
  }
  isScanning = true;
  console.log('--- STARTING LIBRARY SCAN ---');

  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      throw new Error('Config file config.json does not exist');
    }
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const libraries = config.libraries || [];
    const activeIds = new Set();
    const scannedLibs = [];

    for (const rawLibPath of libraries) {
      if (typeof rawLibPath !== 'string' || !rawLibPath.trim()) continue;
      const libPath = path.resolve(rawLibPath.trim());
      if (!fs.existsSync(libPath)) {
        console.warn(`Library path does not exist, skipping: ${libPath}`);
        continue;
      }

      console.log(`Scanning Library path: ${libPath}`);
      const files = await getFilesRecursive(libPath);
      console.log(`Found ${files.length} physical files. Processing...`);
      scannedLibs.push(libPath);

      for (const filePath of files) {
        const scanned = await scanFile(filePath, libPath);
        if (scanned) {
          const id = crypto.createHash('md5').update(filePath).digest('hex');
          activeIds.add(id);
        }
      }
    }

    await cleanupOrphanedBooks(activeIds, scannedLibs);
    console.log('--- SCAN COMPLETE ---');
  } catch (err) {
    console.error('Scan encountered an error:', err);
  } finally {
    isScanning = false;
  }
}

module.exports = {
  scanLibrary,
  getIsScanning: () => isScanning,
  getFilesRecursive,
  cleanupOrphanedBooks,
  MAX_ZIP_ENTRY_BYTES
};
