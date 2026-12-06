const sharp = require('sharp');
const { escapeHtml } = require('../htmlUtils');

// Generate an E-Ink styled SVG fallback cover
async function generateFallbackCover(title, author, format, outputPath) {
  const cleanTitle = escapeHtml(title || 'Unknown Title');
  const cleanAuthor = escapeHtml(String(author || 'Unknown Author').toUpperCase());
  const cleanFormat = escapeHtml((format || 'BOOK').toUpperCase());

  const words = cleanTitle.split(' ');
  const lines = [];
  let currentLine = '';
  for (const word of words) {
    if ((currentLine + ' ' + word).length > 20) {
      lines.push(currentLine.trim());
      currentLine = word;
    } else {
      currentLine += ' ' + word;
    }
  }
  if (currentLine) lines.push(currentLine.trim());

  const displayLines = lines.slice(0, 4);
  const textElements = displayLines.map((line, idx) => {
    const y = 170 + idx * 30;
    return `<text x="150" y="${y}" font-family="'Georgia', serif" font-size="20" font-weight="bold" fill="#000000" text-anchor="middle">${line}</text>`;
  }).join('\n');

  const svg = `
    <svg width="300" height="400" viewBox="0 0 300 400" xmlns="http://www.w3.org/2000/svg">
      <rect width="300" height="400" fill="#ffffff" stroke="#000000" stroke-width="8"/>
      <rect x="12" y="12" width="276" height="376" fill="none" stroke="#000000" stroke-width="1.5"/>
      <text x="150" y="70" font-family="'Georgia', serif" font-size="14" font-weight="bold" fill="#000000" text-anchor="middle" letter-spacing="1.5">${cleanAuthor}</text>
      <line x1="40" y1="95" x2="260" y2="95" stroke="#000000" stroke-width="1.5"/>
      ${textElements}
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

// Clean/compress and save cover buffer to thumbnail directory
async function processAndSaveCover(buffer, outputPath) {
  await sharp(buffer)
    .resize(300, 400, { fit: 'cover' })
    .grayscale()
    .jpeg({ quality: 75, progressive: true })
    .toFile(outputPath);
}

module.exports = {
  generateFallbackCover,
  processAndSaveCover
};
