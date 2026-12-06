const yauzl = require('yauzl');

const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024; // 50 MB cap for zip entry reads

// Helper to open ZIP and return a ZipReader object
function openZip(filePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zipfile) => {
      if (err) return reject(err);
      let openSettled = false;
      const entries = new Map();
      zipfile.readEntry();
      zipfile.on('entry', (entry) => {
        entries.set(entry.fileName, entry);
        zipfile.readEntry();
      });
      zipfile.on('end', () => {
        if (openSettled) return;
        openSettled = true;
        resolve({
          zipfile,
          entries,
          readBuffer(name) {
            const entry = entries.get(name);
            if (!entry) return Promise.reject(new Error(`Entry not found: ${name}`));
            if (entry.uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
              return Promise.reject(new Error(`Entry ${name} exceeds max size (${entry.uncompressedSize} bytes)`));
            }
            return new Promise((res, rej) => {
              let settled = false;
              let streamRef = null;
              let totalBytes = 0;

              function cleanup() {
                clearTimeout(timeoutId);
                if (streamRef) {
                  try { streamRef.destroy(); } catch (_) {}
                }
              }

              function finish(readErr, buf) {
                if (settled) return;
                settled = true;
                cleanup();
                if (readErr) rej(readErr);
                else res(buf);
              }

              let timeoutId = setTimeout(() => {
                finish(new Error(`Read stream timed out for ${name}`));
              }, 10000);

              zipfile.openReadStream(entry, (openErr, stream) => {
                if (openErr) {
                  return finish(openErr);
                }
                if (settled) {
                  try { stream.destroy(); } catch (_) {}
                  return;
                }
                streamRef = stream;
                const chunks = [];
                stream.on('data', (chunk) => {
                  if (settled) return;
                  totalBytes += chunk.length;
                  if (totalBytes > MAX_ZIP_ENTRY_BYTES) {
                    return finish(new Error(`Entry ${name} exceeded max size during read`));
                  }
                  clearTimeout(timeoutId);
                  timeoutId = setTimeout(() => {
                    finish(new Error(`Read stream timed out during data for ${name}`));
                  }, 10000);
                  chunks.push(chunk);
                });
                stream.on('end', () => {
                  finish(null, Buffer.concat(chunks));
                });
                stream.on('error', (streamErr) => {
                  finish(streamErr);
                });
              });
            });
          },
          close() {
            try { zipfile.close(); } catch (_) {}
          }
        });
      });
      zipfile.on('error', (zipErr) => {
        if (!openSettled) {
          openSettled = true;
          try { zipfile.close(); } catch (_) {}
          reject(zipErr);
        }
      });
    });
  });
}

module.exports = {
  MAX_ZIP_ENTRY_BYTES,
  openZip
};
