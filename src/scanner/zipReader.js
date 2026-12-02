const yauzl = require('yauzl');

const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024; // 50 MB cap for zip entry reads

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

            zipfile.openReadStream(entry, (openErr, stream) => {
              if (openErr) {
                clearTimeout(timeoutId);
                return rej(openErr);
              }
              streamRef = stream;
              const chunks = [];
              stream.on('data', (chunk) => {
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
      zipfile.on('error', (zipErr) => {
        zipfile.close();
        reject(zipErr);
      });
    });
  });
}

module.exports = {
  MAX_ZIP_ENTRY_BYTES,
  openZip
};
