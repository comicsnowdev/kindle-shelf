const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const yauzl = require('yauzl');
const sharp = require('sharp');
const { dbRun, dbGet, dbAll, THUMB_DIR } = require('./db');

// Supported formats (All indexed books/comics)
const SUPPORTED_EXTS = ['.epub', '.cbz', '.pdf', '.mobi', '.cbr', '.azw', '.azw3', '.prc'];
const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024; // 50 MB cap for zip entry reads

let isScanning = false;

// Helper to open ZIP and return a ZipReader object
function openZip(filePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err) return reject(err);
      const entries = new Map();
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        entries.set(entry.fileName, entry);
        zipfile.readEntry();
      });
      zipfile.on('end', () => resolve({
        zipfile,
        entries,
        readBuffer(name) {
          const entry = entries.get(name);
          if (!entry) return Promise.reject(new Error(`Entry not found: ${name}`));
          if (entry.uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
            return Promise.reject(new Error(`Entry ${name} exceeds max size (${entry.uncompressedSize} bytes)`));
          }
          return new Promise((res, rej) => {
            let timeoutId = setTimeout(() => {
              cleanup();
              rej(new Error(`Read stream timed out for ${name}`));
            }, 10000);

            let streamRef = null;
            let totalBytes = 0;

            function cleanup() {
              clearTimeout(timeoutId);
              if (streamRef) {
                try { streamRef.destroy(); } catch (_) {}
              }
            }

            zipfile.openReadStream(entry, (err, stream) => {
              if (err) {
                clearTimeout(timeoutId);
                return rej(err);
              }
              streamRef = stream;
              const chunks = [];
              stream.on('data', chunk => {
                totalBytes += chunk.length;
                if (totalBytes > MAX_ZIP_ENTRY_BYTES) {
                  cleanup();
                  return rej(new Error(`Entry ${name} exceeded max size during read`));
                }
                clearTimeout(timeoutId);
                timeoutId = setTimeout(() => {
                  cleanup();
                  rej(new Error(`Read stream timed out during data for ${name}`));
                }, 10000);
                chunks.push(chunk);
              });
              stream.on('end', () => {
                cleanup();
                res(Buffer.concat(chunks));
              });
              stream.on('error', (streamErr) => {
                cleanup();
                rej(streamErr);
              });
            });
          });
        },
        close() {
          zipfile.close();
        }
      }));
      zipfile.on('error', (err) => {
        zipfile.close();
        reject(err);
      });
    });
  });
}

// Generate a premium E-Ink styled SVG fallback cover
async function generateFallbackCover(title, author, format, outputPath) {
  // Clean up title/author for SVG insertion
  const cleanTitle = (title || 'Unknown Title').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cleanAuthor = (author || 'Unknown Author').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const cleanFormat = (format || 'BOOK').toUpperCase();

  // Split title into lines if too long (max 20 chars per line)
  const words = cleanTitle.split(' ');
  const lines = [];
  let currentLine = '';
  for (const w of words) {
    if ((currentLine + ' ' + w).length > 20) {
      lines.push(currentLine.trim());
      currentLine = w;
    } else {
      currentLine += ' ' + w;
    }
  }
  if (currentLine) lines.push(currentLine.trim());
  
  // Keep only top 4 lines
  const displayLines = lines.slice(0, 4);
  const textElements = displayLines.map((line, idx) => {
    const y = 170 + idx * 30;
    return `<text x="150" y="${y}" font-family="'Georgia', serif" font-size="20" font-weight="bold" fill="#000000" text-anchor="middle">${line}</text>`;
  }).join('\n');

  const svg = `
    <svg width="300" height="400" viewBox="0 0 300 400" xmlns="http://www.w3.org/2000/svg">
      <!-- Outer Border -->
      <rect width="300" height="400" fill="#ffffff" stroke="#000000" stroke-width="8"/>
      <!-- Inner Border -->
      <rect x="12" y="12" width="276" height="376" fill="none" stroke="#000000" stroke-width="1.5"/>
      <!-- Author at Top -->
      <text x="150" y="70" font-family="'Georgia', serif" font-size="14" font-weight="bold" fill="#000000" text-anchor="middle" letter-spacing="1.5">${cleanAuthor.toUpperCase()}</text>
      <line x1="40" y1="95" x2="260" y2="95" stroke="#000000" stroke-width="1.5"/>
      
      <!-- Title in Middle -->
      ${textElements}
      
      <!-- Bottom Accent and Format Badge -->
      <line x1="40" y1="315" x2="260" y2="315" stroke="#000000" stroke-width="1"/>
      <rect x="110" y="335" width="80" height="26" fill="#000000" rx="3"/>
      <text x="150" y="352" font-family="sans-serif" font-size="11" font-weight="bold" fill="#ffffff" text-anchor="middle" letter-spacing="1">${cleanFormat}</text>
    </svg>
  `;

  await sharp(Buffer.from(svg))
    .grayscale()
    .jpeg({ quality: 80 })
    .toFile(outputPath);
}

// Helper to clean/compress and save cover buffer to thumbnail directory
async function processAndSaveCover(buffer, outputPath) {
  await sharp(buffer)
    .resize(300, 400, { fit: 'cover' })
    .grayscale()
    .jpeg({ quality: 75, progressive: true })
    .toFile(outputPath);
}

// EPUB Extraction
async function extractEpub(filePath, id, destCoverPath) {
  let zip = null;
  try {
    zip = await openZip(filePath);
    
    // 1. Read container.xml
    if (!zip.entries.has('META-INF/container.xml')) {
      throw new Error('Missing META-INF/container.xml');
    }
    const containerBuf = await zip.readBuffer('META-INF/container.xml');
    const containerStr = containerBuf.toString('utf8');
    const rootfileMatch = containerStr.match(/full-path=["']([^"']+)["']/);
    if (!rootfileMatch) throw new Error('Could not find OPF path in container.xml');
    
    const opfPath = rootfileMatch[1];
    if (!zip.entries.has(opfPath)) throw new Error(`OPF file not found: ${opfPath}`);
    
    // 2. Read OPF
    const opfBuf = await zip.readBuffer(opfPath);
    const opfStr = opfBuf.toString('utf8');
    
    // Parse title & author
    const titleMatch = opfStr.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
    const authorMatch = opfStr.match(/<dc:creator[^>]*>([^<]+)<\/dc:creator>/i);
    
    const title = titleMatch ? titleMatch[1].trim() : path.basename(filePath, '.epub');
    const author = authorMatch ? authorMatch[1].trim() : 'Unknown Author';
    
    // Parse Cover Image
    let coverBuffer = null;
    let coverHref = null;
    
    // Try modern manifest property cover-image
    const itemMatch = opfStr.match(/<item[^>]+href=["']([^"']+)["'][^>]+properties=["']cover-image["']/i) ||
                      opfStr.match(/<item[^>]+properties=["']cover-image["'][^>]+href=["']([^"']+)["']/i);
                      
    if (itemMatch) {
      coverHref = itemMatch[1];
    } else {
      // Try legacy meta tag
      const metaCoverMatch = opfStr.match(/<meta[^>]+name=["']cover["'][^>]+content=["']([^"']+)["']/i) ||
                            opfStr.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']cover["']/i);
      if (metaCoverMatch) {
        const coverId = metaCoverMatch[1];
        // Find item with id coverId
        const itemByIdRegex = new RegExp(`<item[^>]+id=["']${coverId}["'][^>]+href=["']([^"']+)["']`, 'i');
        const itemByIdMatch = opfStr.match(itemByIdRegex);
        if (itemByIdMatch) {
          coverHref = itemByIdMatch[1];
        }
      }
    }
    
    // If still no cover, look for any item containing "cover" and "image" in the ID/href
    if (!coverHref) {
      const fallbackItemMatch = opfStr.match(/<item[^>]+id=["'][^"']*cover[^"']*["'][^>]+href=["']([^"']+)["']/i) ||
                                opfStr.match(/<item[^>]+href=["']([^"']+)["'][^>]+id=["'][^"']*cover[^"']*["']/i);
      if (fallbackItemMatch) {
        coverHref = fallbackItemMatch[1];
      }
    }
    
    if (coverHref) {
      // Hrefs are HTML-decoded sometimes or contain relative parts
      coverHref = decodeURIComponent(coverHref);
      const opfDir = path.dirname(opfPath);
      // Resolve path
      let fullCoverPath = coverHref;
      if (opfDir !== '.') {
        fullCoverPath = path.posix.join(opfDir, coverHref);
      }
      
      // Check if entry exists
      if (zip.entries.has(fullCoverPath)) {
        coverBuffer = await zip.readBuffer(fullCoverPath);
      } else {
        // Try casing variants or loose match
        const lowerCover = fullCoverPath.toLowerCase();
        for (const entryName of zip.entries.keys()) {
          if (entryName.toLowerCase() === lowerCover) {
            coverBuffer = await zip.readBuffer(entryName);
            break;
          }
        }
      }
    }
    
    if (coverBuffer) {
      await processAndSaveCover(coverBuffer, destCoverPath);
      return { title, author, hasCover: true };
    } else {
      await generateFallbackCover(title, author, 'epub', destCoverPath);
      return { title, author, hasCover: false };
    }
  } catch (err) {
    console.error(`EPUB parse failed for ${path.basename(filePath)}:`, err.message);
    const title = path.basename(filePath, '.epub');
    await generateFallbackCover(title, 'Unknown Author', 'epub', destCoverPath);
    return { title, author: 'Unknown Author', hasCover: false };
  } finally {
    if (zip) zip.close();
  }
}

// CBZ Extraction
async function extractCbz(filePath, id, destCoverPath) {
  let zip = null;
  try {
    zip = await openZip(filePath);
    
    // List entries and filter for images
    const entries = Array.from(zip.entries.keys())
      .filter(name => {
        const lower = name.toLowerCase();
        const ext = path.extname(lower);
        return (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp') &&
               !name.split('/').some(part => part.startsWith('.') || part === '__MACOSX');
      })
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
      
    if (entries.length === 0) throw new Error('No image entries found in CBZ');
    
    const coverEntry = entries[0];
    const buffer = await zip.readBuffer(coverEntry);
    
    await processAndSaveCover(buffer, destCoverPath);
    
    // Parse title from filename
    const title = path.basename(filePath, '.cbz');
    return { title, author: 'Comic Book', hasCover: true };
  } catch (err) {
    console.error(`CBZ parse failed for ${path.basename(filePath)}:`, err.message);
    const title = path.basename(filePath, '.cbz');
    await generateFallbackCover(title, 'Comic Book', 'cbz', destCoverPath);
    return { title, author: 'Comic Book', hasCover: false };
  } finally {
    if (zip) zip.close();
  }
}

// PDF Extraction using native `pdftoppm`
function extractPdf(filePath, id, destCoverPath) {
  return new Promise((resolve) => {
    const title = path.basename(filePath, '.pdf');
    const author = 'PDF Document';
    const tempPrefix = path.join(path.dirname(destCoverPath), `temp_${id}`);
    
    // Run pdftoppm to extract page 1
    // -f 1 (first page) -l 1 (last page) -png (png format) -r 75 (75 DPI is plenty for thumbnails)
    // Using execFile with arguments array to completely prevent command injection
    execFile('pdftoppm', ['-png', '-f', '1', '-l', '1', '-r', '75', filePath, tempPrefix], { timeout: 15000 }, async (err) => {
      try {
        if (err) {
          console.error(`PDF pdftoppm extract failed for ${title}:`, err.message);
          await generateFallbackCover(title, author, 'pdf', destCoverPath);
          return resolve({ title, author, hasCover: false });
        }
        
        // pdftoppm outputs files like prefix-1.png or prefix-01.png or prefix-001.png
        let tempFile = `${tempPrefix}-1.png`;
        if (!fs.existsSync(tempFile)) {
          tempFile = `${tempPrefix}-01.png`;
        }
        if (!fs.existsSync(tempFile)) {
          tempFile = `${tempPrefix}-001.png`;
        }
        
        if (fs.existsSync(tempFile)) {
          try {
            const buffer = fs.readFileSync(tempFile);
            await processAndSaveCover(buffer, destCoverPath);
            fs.unlinkSync(tempFile); // clean up
            return resolve({ title, author, hasCover: true });
          } catch (procErr) {
            console.error(`PDF cover processing failed for ${title}:`, procErr.message);
          }
        }
        
        // Fallback
        await generateFallbackCover(title, author, 'pdf', destCoverPath);
        resolve({ title, author, hasCover: false });
      } catch (cbErr) {
        console.error(`Fatal PDF extraction error for ${title}:`, cbErr.message);
        resolve({ title, author, hasCover: false });
      }
    });
  });
}

// MOBI / CBR Fallback Parsing & Cover Generation
async function parseMobiOrCbr(filePath, id, destCoverPath, ext) {
  const cleanExt = ext.replace('.', '').toLowerCase();
  const baseName = path.basename(filePath, ext);
  
  // Try to parse "Title - Author" or "Author - Title"
  let title = baseName;
  let author = cleanExt.toUpperCase() + ' Document';
  
  const separatorMatch = baseName.match(/^(.+?)\s+-\s+(.+)$/);
  if (separatorMatch) {
    // If one of the parts looks like a format indicator or comic group, keep as is.
    // Otherwise, assign first to Title, second to Author
    title = separatorMatch[1].trim();
    author = separatorMatch[2].trim();
  }
  
  await generateFallbackCover(title, author, cleanExt, destCoverPath);
  return { title, author, hasCover: false };
}

// Scan a single file and upsert it into database
async function scanFile(filePath, libraryRoot) {
  const ext = path.extname(filePath).toLowerCase();
  if (!SUPPORTED_EXTS.includes(ext)) return;
  
  const stats = fs.statSync(filePath);
  const mtime = stats.mtimeMs;
  const fileSize = stats.size;
  const fileName = path.basename(filePath);
  
  // Generate stable ID based on absolute path
  const id = crypto.createHash('md5').update(filePath).digest('hex');
  const relativePath = path.relative(libraryRoot, filePath);
  const parentDir = path.dirname(relativePath) === '.' ? '' : path.dirname(relativePath);
  
  // Check if file is already scanned and unmodified
  const existing = await dbGet('SELECT mtime, coverPath FROM books WHERE id = ?', [id]);
  
  const destCoverPath = path.join(THUMB_DIR, `${id}.jpg`);
  
  if (existing && existing.mtime === mtime && fs.existsSync(destCoverPath)) {
    // Unmodified, skip parsing
    return;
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
  
  // Insert or Replace into database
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
    `/thumbnail/${id}`, // Web accessible thumbnail URL
    mtime,
    Date.now()
  ]);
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
        fs.unlinkSync(coverImg);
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
    const configPath = path.join(__dirname, 'config.json');
    if (!fs.existsSync(configPath)) {
      throw new Error('Config file config.json does not exist');
    }
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const libraries = config.libraries || [];
    const activeIds = new Set();
    const scannedLibs = [];
    
    for (const libPath of libraries) {
      if (!fs.existsSync(libPath)) {
        console.warn(`Library path does not exist, skipping: ${libPath}`);
        continue;
      }
      
      console.log(`Scanning Library path: ${libPath}`);
      const files = await getFilesRecursive(libPath);
      console.log(`Found ${files.length} physical files. Processing...`);
      scannedLibs.push(path.resolve(libPath));
      
      for (const filePath of files) {
        await scanFile(filePath, libPath);
        const id = crypto.createHash('md5').update(filePath).digest('hex');
        activeIds.add(id);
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
