const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { openZip } = require('./zipReader');
const { generateFallbackCover, processAndSaveCover } = require('./coverGenerator');

function findCoverHref(opfStr) {
  const itemMatch = opfStr.match(/<item[^>]+href=["']([^"']+)["'][^>]+properties=["']cover-image["']/i) ||
                    opfStr.match(/<item[^>]+properties=["']cover-image["'][^>]+href=["']([^"']+)["']/i);
  if (itemMatch) return itemMatch[1];

  const metaCoverMatch = opfStr.match(/<meta[^>]+name=["']cover["'][^>]+content=["']([^"']+)["']/i) ||
                         opfStr.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']cover["']/i);
  if (metaCoverMatch) {
    const coverId = metaCoverMatch[1];
    const itemByIdRegex = new RegExp(`<item[^>]+id=["']${coverId}["'][^>]+href=["']([^"']+)["']`, 'i');
    const itemByIdMatch = opfStr.match(itemByIdRegex);
    if (itemByIdMatch) return itemByIdMatch[1];
  }

  const fallbackMatch = opfStr.match(/<item[^>]+id=["'][^"']*cover[^"']*["'][^>]+href=["']([^"']+)["']/i) ||
                        opfStr.match(/<item[^>]+href=["']([^"']+)["'][^>]+id=["'][^"']*cover[^"']*["']/i);
  return fallbackMatch ? fallbackMatch[1] : null;
}

// EPUB Extraction
async function extractEpub(filePath, id, destCoverPath) {
  let zip = null;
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
    const title = titleMatch ? titleMatch[1].trim() : path.basename(filePath, '.epub');
    const author = authorMatch ? authorMatch[1].trim() : 'Unknown Author';

    let coverBuffer = null;
    let coverHref = findCoverHref(opfStr);

    if (coverHref) {
      coverHref = decodeURIComponent(coverHref);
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

    execFile('pdftoppm', ['-png', '-f', '1', '-l', '1', '-r', '75', filePath, tempPrefix], { timeout: 15000 }, async (err) => {
      try {
        if (err) {
          console.error(`PDF pdftoppm extract failed for ${title}:`, err.message);
          await generateFallbackCover(title, author, 'pdf', destCoverPath);
          return resolve({ title, author, hasCover: false });
        }

        const candidates = [`${tempPrefix}-1.png`, `${tempPrefix}-01.png`, `${tempPrefix}-001.png`];
        const tempFile = candidates.find((candidate) => fs.existsSync(candidate));

        if (tempFile) {
          try {
            const buffer = fs.readFileSync(tempFile);
            await processAndSaveCover(buffer, destCoverPath);
            fs.unlinkSync(tempFile);
            return resolve({ title, author, hasCover: true });
          } catch (procErr) {
            console.error(`PDF cover processing failed for ${title}:`, procErr.message);
          }
        }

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
  extractEpub,
  extractCbz,
  extractPdf,
  parseMobiOrCbr
};
