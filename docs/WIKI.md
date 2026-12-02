# Kindle Shelf Wiki

## Architecture

Kindle Shelf runs two Express applications inside one Node.js process (`server.js`).

The Admin Console listens on `127.0.0.1:7979` by default (`adminHost` / `adminPort`). It provides a web UI to trigger or schedule library scans, edit server settings, manage users and PINs, and assign folder permissions.

The User Server (`userApp`) listens on a single port (`8080` by default, configured via `port` or `PORT`). When `requireLogin` is `false` (the default), visitors can browse and download the full library without signing in. When `requireLogin` is `true`, middleware resolves the active user and their allowed folders from the `ks_sess` session cookie.

Persistent state lives under `data/`:

- `data/kindle-shelf.db`: SQLite database (`better-sqlite3` in WAL mode with `synchronous = NORMAL` and `foreign_keys = ON`) containing three tables: `books`, `users`, and `user_permissions`.
- `data/secret.key`: Auto-generated 32-byte hex HMAC secret (file mode `0600`) used to sign session cookies and download URLs.
- `data/thumbnails/`: Grayscale JPEG covers named `<md5-of-filePath>.jpg`.

On first startup, if the `users` table is empty, `db.js` seeds a default `User 1` record.

## Configuration

Settings live in `config.json` in the project root (see `config.example.json` for a template), with optional environment overrides.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `port` | number | `8080` | Port for the user library web UI (overridden by `PORT` env var). |
| `adminPort` | number | `7979` | Port for the Admin Console (overridden by `ADMIN_PORT` env var). |
| `adminHost` | string | `"127.0.0.1"` | Bind address for the Admin Console (overridden by `ADMIN_HOST` env var). |
| `libraries` | string[] | `[]` | List of library root directories to scan. `/browse` reads `libraries[0]` as the browsable root. |
| `libraryName` | string | `"Kindle Bookshelf"` | Name shown in page titles and headers. |
| `basePath` | string | `""` | Optional URL path prefix (such as `"/books"`) mounted on both the Admin Console and the user port (`baseUrl` is also accepted). |
| `requireLogin` | boolean | `false` | Require users to sign in at `/login` before browsing or downloading books. |
| `adminPasswordHash` | string | `""` | Optional salted `scrypt` hash protecting the Admin Console (set via Admin Console Settings). |
| `scanIntervalValue` | number | `0` | Positive integer for scheduled background scans. Set to `0` to disable automatic scans. |
| `scanIntervalUnit` | string | `"hours"` | Interval unit for scheduled scans: `"hours"`, `"days"`, or `"weeks"`. |

### Environment variables

- `PORT`: Overrides `config.port` when determining the user port.
- `ADMIN_PORT`: Overrides `config.adminPort` (defaults to `7979`).
- `ADMIN_HOST`: Overrides `config.adminHost` (defaults to `127.0.0.1`). Set `ADMIN_HOST=0.0.0.0` (or `"adminHost": "0.0.0.0"` in `config.json`) to expose the Admin Console on your LAN.
- `ADMIN_PASSWORD`: Optional plaintext password protecting the Admin Console. When set, it takes precedence over `adminPasswordHash`.
- `NODE_ENV`: Set to `production` in `kindle-shelf.service`.

## Admin console and authentication

Open `http://<host>:7979<basePath>` in a desktop or mobile browser. If an admin password is set via `ADMIN_PASSWORD` or `adminPasswordHash`, the console redirects to `/login` and issues an `HttpOnly`, `SameSite=Lax` `ks_admin_sess` cookie upon sign-in (with `Secure` added automatically over HTTPS or `X-Forwarded-Proto: https`). The Admin Console blocks an IP for 15 minutes after 5 failed login attempts, and POST routes require a valid CSRF token and matching `Origin` or `Host` header.

### Managing users and PINs

To add a user in the Admin Console, enter a username and a PIN or passphrase of at least 6 characters or digits. Kindle Shelf stores the PIN as a salted `scrypt` hash in SQLite (`users.pinHash`).

You can set or reset any user's PIN from the Admin Console. Changing a PIN increments `sessionVersion` in SQLite, which invalidates all existing `ks_sess` cookies and signed download URLs for that user. Deleting a user removes the account and its `user_permissions` rows via `ON DELETE CASCADE`.

### User login and session behavior

By default, `requireLogin` is `false` and the user port (`:8080`) serves the library without a login prompt.

When `requireLogin` is `true` (set in the Admin Console Settings or `config.json`):

- Unauthenticated requests to `/` or `/browse` redirect to `/login`, which serves a zero-JavaScript HTML form for e-ink browsers.
- Users sign in with their username and PIN/passphrase. The server blocks an IP for 15 minutes after 5 failed login attempts.
- A valid sign-in sets an HMAC-SHA256 signed `ks_sess` cookie (`HttpOnly`, `SameSite=Lax`, 30-day `Max-Age`). The server adds the `Secure` flag automatically when the request arrives over HTTPS or includes `X-Forwarded-Proto: https`.
- Because e-ink browsers and downloaders often omit session cookies on file downloads, `/browse` and `/search` append a short-lived (5-minute) HMAC-SHA256 `?sig=` token to `/download/:id` links. The download endpoint accepts either a valid `ks_sess` cookie or a valid `?sig=` token encoding the book ID, user ID, and `sessionVersion`.
- Submitting `POST /logout` clears `ks_sess` and redirects to `/login`.

### Folder permissions and virtual roots

You can grant each user access to `/` (the entire library root) or to specific subfolders found during library scans. Granting `/` stores an empty string (`""`) in `user_permissions`, letting the user browse from the root directory into any subfolder. When a user only has specific folder permissions, their home page (`/browse`) lists those folders as virtual roots with no root-level books.

When `requireLogin` is enabled, the server runs `isPathAllowed` on `/browse`, `/search`, `/download/:id`, and `/thumbnail/:id`, returning HTTP `403` if a path falls outside the user's allowed folders.

## Library scanning and thumbnails

### Supported formats and grouping

The scanner indexes `.epub`, `.cbz`, `.pdf`, `.mobi`, `.cbr`, `.azw`, `.azw3`, and `.prc` files (`scanner.js`). The download route also serves `.zip` MIME types if present.

When rendering folder views and search results, `groupBooks()` merges files that share the same base filename in a folder into one card:

- Metadata (title, author, cover) prefers `.epub` when multiple formats exist.
- Download links appear in order: `.azw3`, `.mobi`, `.prc`, `.azw`, followed by any other format.
- Views paginate at 12 grouped books per page.

### Incremental scanning and cover extraction

During a scan, the scanner walks each directory in `libraries` recursively while skipping symbolic links. Each file gets a deterministic ID from the MD5 hash of its full path. If a file's `mtime` matches the database record and its thumbnail exists in `data/thumbnails/`, the scanner skips it.

For unindexed or modified files, the scanner writes `300x400` grayscale JPEG covers:

- `.epub`: Reads `META-INF/container.xml` and the OPF manifest for `dc:title`, `dc:creator`, and cover images (`cover-image` property, legacy `meta[name="cover"]`, or fallback `cover` item IDs). Reads from zip entries stop at 50 MB or after a 10-second timeout.
- `.cbz`: Picks the first sorted image (`.jpg`, `.jpeg`, `.png`, `.webp`), ignoring hidden files and `__MACOSX` entries.
- `.pdf`: Runs `pdftoppm -png -f 1 -l 1 -r 75` with a 15-second timeout to render page 1, then converts it with `sharp`.
- `.mobi`, `.cbr`, `.azw`, `.azw3`, `.prc`, and fallbacks: Parses `"Title - Author"` from the filename if present and renders an E-Ink bordered SVG fallback cover.

At the end of a scan, `cleanupOrphanedBooks()` removes database entries and thumbnail files for any books inside the scanned libraries that are no longer on disk.

### Scan scheduling

A scan runs automatically on server startup. You can also trigger a manual scan from the Admin Console or save an interval (`scanIntervalValue` and `scanIntervalUnit`), which writes `config.json` atomically and reloads the background timer.

## Systemd deployment

`kindle-shelf.service` provides a sample systemd unit:

- Waits for `network.target`, `local-fs.target`, and the media mount (`RequiresMountsFor=/mnt/media`).
- Runs as `User=your-user` from `/opt/kindle-shelf` with `ExecStart=/usr/local/bin/node server.js` and `Environment=NODE_ENV=production PORT=8080`.
- Enables `NoNewPrivileges=true`, `ProtectSystem=strict`, `ProtectHome=read-only`, and `ReadWritePaths=/opt/kindle-shelf/data /opt/kindle-shelf`.

To install and start the service (adjust paths and `User` to match your host):

```bash
sudo cp /opt/kindle-shelf/kindle-shelf.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kindle-shelf
```

## Troubleshooting

### User sees no books or gets 403 when login is enabled

A user with no rows in `user_permissions` sees no books or gets HTTP `403`. Open the Admin Console on port `7979` and grant `/` (or specific folders) to that user.

### User login fails or sessions expire unexpectedly

Verify that the user has a PIN of at least 6 characters set in the Admin Console. Resetting a user's PIN increments `sessionVersion` and signs out all active sessions for that account. Repeated failed logins trigger a 15-minute lockout after 5 attempts per IP.

### PDFs show generated text covers instead of page 1

Verify `pdftoppm` is installed and on `PATH` (`which pdftoppm`). On Debian or Ubuntu, install `poppler-utils`.

### 404 on `/` or missing CSS

If `basePath` (or `baseUrl`) is set in `config.json` (for example `"/books"`), access both the Admin Console and the user port under that prefix (such as `http://localhost:7979/books` and `http://localhost:8080/books`).

## Support

If you find Kindle Shelf useful, consider supporting development:

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/comicsnow)

## License

This project is licensed under the [MIT License](../LICENSE).
