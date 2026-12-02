// Shared ebook and comic format definitions, MIME types, and Kindle compatibility rules.

const SUPPORTED_EXTS = ['.epub', '.cbz', '.pdf', '.mobi', '.cbr', '.azw', '.azw3', '.prc'];

const KINDLE_COMPATIBLE_EXTS = ['.mobi', '.azw', '.azw3', '.prc'];

const FORMAT_PRIORITY = {
  '.azw3': 1,
  '.mobi': 2,
  '.prc': 3,
  '.azw': 4
};

const MIME_TYPES = {
  '.epub': 'application/epub+zip',
  '.cbz': 'application/x-cbz',
  '.pdf': 'application/pdf',
  '.mobi': 'application/x-mobipocket-ebook',
  '.cbr': 'application/x-cbr',
  '.azw': 'application/vnd.amazon.mobi8-ebook',
  '.azw3': 'application/x-mobi-eight-ebook',
  '.prc': 'application/x-mobipocket-ebook',
  '.zip': 'application/zip'
};

const DEVICE_SUPPORTED_EXTS = {
  kindle: ['.mobi', '.azw', '.azw3', '.prc', '.pdf'],
  kobo: ['.epub', '.pdf', '.cbz', '.cbr', '.mobi'],
  desktop: SUPPORTED_EXTS
};

function detectDevice(userAgent) {
  if (typeof userAgent !== 'string') return 'desktop';
  if (/kindle|silk/i.test(userAgent)) return 'kindle';
  if (/kobo/i.test(userAgent)) return 'kobo';
  return 'desktop';
}

function isFormatSupportedForDevice(ext, device = 'desktop', { allowPdfDownloads = true } = {}) {
  if (typeof ext !== 'string') return false;
  const lowerExt = ext.toLowerCase();
  if (lowerExt === '.pdf' && allowPdfDownloads === false && (device === 'kindle' || device === 'kobo')) {
    return false;
  }
  const supported = DEVICE_SUPPORTED_EXTS[device] || DEVICE_SUPPORTED_EXTS.desktop;
  return supported.includes(lowerExt);
}

function isKindleCompatible(ext) {
  if (typeof ext !== 'string') return false;
  return KINDLE_COMPATIBLE_EXTS.includes(ext.toLowerCase());
}

module.exports = {
  SUPPORTED_EXTS,
  KINDLE_COMPATIBLE_EXTS,
  DEVICE_SUPPORTED_EXTS,
  FORMAT_PRIORITY,
  MIME_TYPES,
  isKindleCompatible,
  detectDevice,
  isFormatSupportedForDevice
};
