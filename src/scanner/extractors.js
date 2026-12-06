const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { openZip } = require('./zipReader');
const { generateFallbackCover, processAndSaveCover } = require('./coverGenerator');

function getAttrValue(attrText, attrName) {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = attrText.match(re);
  return match ? (match[1] !== undefined ? match[1] : match[2]) : null;
}

function findCoverHref(opfStr) {
  if (typeof opfStr !== 'string' || !opfStr) return null;

  const itemTags = opfStr.match(/<item\b[^>]*>/gi) || [];
  for (const tag of itemTags) {
    const props = getAttrValue(tag, 'properties');
    if (props && props.split(/\s+/).some((p) => p.toLowerCase() === 'cover-image')) {
      const href = getAttrValue(tag, 'href');
      if (href) return href;
    }
  }

  let coverId = null;
  const metaTags = opfStr.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const name = getAttrValue(tag, 'name');
    if (name && name.toLowerCase() === 'cover') {
      coverId = getAttrValue(tag, 'content');
      if (coverId) break;
    }
  }

  if (coverId) {
    const targetId = coverId.toLowerCase();
    for (const tag of itemTags) {
      const id = getAttrValue(tag, 'id');
      if (id && id.toLowerCase() === targetId) {
        const href = getAttrValue(tag, 'href');
        if (href) return href;
      }
    }
  }

  for (const tag of itemTags) {
    const id = getAttrValue(tag, 'id');
    if (id && id.toLowerCase().includes('cover')) {
      const href = getAttrValue(tag, 'href');
      if (href) return href;
    }
  }

  return null;
}

// EPUB Extraction
async function extractEpub(filePath, id, destCoverPath) {
  let zip = null;
  const fallbackTitle = path.basename(filePath, path.extname(filePath));
  try {
    zip = await openZip(filePath);
    if (!zip.entries.has('META-INF/container.xml')) {
      throw new Error('Missing META-INF/container.xml');
    }

    const containerStr = (await zip.readBuffer('META-INF/container.xml')).toString('utf8');
    const rootfileMatch = containerStr.match(/full-path=["']([^"']+)["']/);
    if (!rootfileMatch) throw new Error('Could not find OPF path in container.xml');

    const opfPath = rootfileMatch[1];
    if (!zip.entries.has(opfPath)) throw new Error(`OPF file not found: ${opfPath}`);

    const opfStr = (await zip.readBuffer(opfPath)).toString('utf8');
    const titleMatch = opfStr.match(/<dc:title[^>]*>([^<]+)<\/dc:title>/i);
    const authorMatch = opfStr.match(/<dc:creator[^>]*>([^<]+)<\/dc:creator>/i);
    const title = titleMatch ? titleMatch[1].trim() : fallbackTitle;
    const author = authorMatch ? authorMatch[1].trim() : 'Unknown Author';

    let coverBuffer = null;
    let coverHref = findCoverHref(opfStr);

    if (coverHref) {
      try {
        coverHref = decodeURIComponent(coverHref);
      } catch (_) {}
      const opfDir = path.dirname(opfPath);
      const fullCoverPath = opfDir !== '.' ? path.posix.join(opfDir, coverHref) : coverHref;

      if (zip.entries.has(fullCoverPath)) {
        coverBuffer = await zip.readBuffer(fullCoverPath);
      } else {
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
    }

    await generateFallbackCover(title, author, 'epub', destCoverPath);
    return { title, author, hasCover: false };
  } catch (err) {
    console.error(`EPUB parse failed for ${path.basename(filePath)}:`, err.message);
    await generateFallbackCover(fallbackTitle, 'Unknown Author', 'epub', destCoverPath);
    return { title: fallbackTitle, author: 'Unknown Author', hasCover: false };
  } finally {
    if (zip) zip.close();
  }
}

// CBZ Extraction
async function extractCbz(filePath, id, destCoverPath) {
  let zip = null;
  const title = path.basename(filePath, path.extname(filePath));
  try {
    zip = await openZip(filePath);
    const entries = Array.from(zip.entries.keys())
      .filter((name) => {
        const ext = path.extname(name.toLowerCase());
        return (ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp') &&
               !name.split('/').some((part) => part.startsWith('.') || part === '__MACOSX');
      })
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    if (entries.length === 0) throw new Error('No image entries found in CBZ');

    const buffer = await zip.readBuffer(entries[0]);
    await processAndSaveCover(buffer, destCoverPath);

    return { title, author: 'Comic Book', hasCover: true };
  } catch (err) {
    console.error(`CBZ parse failed for ${path.basename(filePath)}:`, err.message);
    await generateFallbackCover(title, 'Comic Book', 'cbz', destCoverPath);
    return { title, author: 'Comic Book', hasCover: false };
  } finally {
    if (zip) zip.close();
  }
}

// PDF Extraction using native `pdftoppm`
function extractPdf(filePath, id, destCoverPath) {
  return new Promise((resolve) => {
    const title = path.basename(filePath, path.extname(filePath));
    const author = 'PDF Document';
    const tempPrefix = path.join(path.dirname(destCoverPath), `temp_${id}`);
    const tempFile = `${tempPrefix}.png`;

    execFile(
      'pdftoppm',
      ['-png', '-f', '1', '-l', '1', '-r', '75', '-singlefile', '--', filePath, tempPrefix],
      { timeout: 15000 },
      async (err) => {
        let result = { title, author, hasCover: false };
        try {
          if (err) {
            console.error(`PDF pdftoppm extract failed for ${title}:`, err.message);
            await generateFallbackCover(title, author, 'pdf', destCoverPath);
          } else if (fs.existsSync(tempFile)) {
            const buffer = fs.readFileSync(tempFile);
            await processAndSaveCover(buffer, destCoverPath);
            result = { title, author, hasCover: true };
          } else {
            await generateFallbackCover(title, author, 'pdf', destCoverPath);
          }
        } catch (procErr) {
          console.error(`PDF cover processing failed for ${title}:`, procErr.message);
          try {
            await generateFallbackCover(title, author, 'pdf', destCoverPath);
          } catch (_) {}
        } finally {
          try {
            if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
          } catch (_) {}
        }
        resolve(result);
      }
    );
  });
}

// MOBI / CBR Fallback Parsing & Cover Generation
async function parseMobiOrCbr(filePath, id, destCoverPath, ext) {
  const cleanExt = ext.replace('.', '').toLowerCase();
  const baseName = path.basename(filePath, path.extname(filePath));

  let title = baseName;
  let author = `${cleanExt.toUpperCase()} Document`;

  const separatorMatch = baseName.match(/^(.+?)\s+-\s+(.+)$/);
  if (separatorMatch) {
    title = separatorMatch[1].trim();
    author = separatorMatch[2].trim();
  }

  await generateFallbackCover(title, author, cleanExt, destCoverPath);
  return { title, author, hasCover: false };
}

module.exports = {
  findCoverHref,
  extractEpub,
  extractCbz,
  extractPdf,
  parseMobiOrCbr
};
