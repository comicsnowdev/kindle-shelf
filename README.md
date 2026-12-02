# Kindle Shelf

A lightweight, zero-JavaScript e-book and comic server built for Kindle E-Ink browsers.

## Why Kindle Shelf

- Server-rendered HTML and CSS with no client-side JavaScript, built for high-contrast E-Ink displays with search and folder browsing.
- Indexes `.epub`, `.cbz`, `.pdf`, `.mobi`, `.cbr`, `.azw`, `.azw3`, and `.prc` files, groups matching editions on one card, and generates grayscale JPEG covers.
- Runs an isolated HTTP listener per user on its own port, with folder-level permissions managed from a web admin console.
- Scans for new or modified books on startup and on a configurable schedule, and removes deleted files from the index.

## Quick start

### Prerequisites

- Node.js (with `npm` or `pnpm`)
- `poppler-utils` (`pdftoppm`) if you want cover thumbnails extracted from PDFs. Without it, Kindle Shelf generates text covers.

### Install and run

1. Install dependencies:

   ```bash
   npm install
   ```

2. Edit `config.json` to point `libraries` to your book directory and set your preferred `port`, `libraryName`, and `baseUrl`:

   ```json
   {
     "port": 8080,
     "libraries": [
       "/path/to/your/books"
     ],
     "libraryName": "Kindle Bookshelf",
     "baseUrl": "/books",
     "scanIntervalValue": 1,
     "scanIntervalUnit": "days"
   }
   ```

3. Start the server:

   ```bash
   npm start
   ```

4. Open the Admin Console at `http://localhost:7979/books` (or omit `/books` if `baseUrl` is empty), grant folder access to `User 1`, and browse your shelf at `http://localhost:8080/books`.

## Documentation

See [docs/WIKI.md](docs/WIKI.md) for the full operator manual:

- [Architecture](docs/WIKI.md#architecture)
- [Configuration](docs/WIKI.md#configuration)
- [Admin console and multi-user access](docs/WIKI.md#admin-console-and-multi-user-access)
- [Library scanning and thumbnails](docs/WIKI.md#library-scanning-and-thumbnails)
- [Systemd deployment](docs/WIKI.md#systemd-deployment)
- [Troubleshooting](docs/WIKI.md#troubleshooting)

## Testing

Run the unit test suite with Node's built-in test runner:

```bash
npm test
```

## Support

If you find Kindle Shelf useful, consider supporting development:

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/comicsnow)

## License

This project is licensed under the [MIT License](LICENSE).
