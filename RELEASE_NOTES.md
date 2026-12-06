# Release Notes

## v1.0.1 — Security Hardening & E-Ink Reliability

This patch release hardens HTTP security, authentication, and database file permissions while keeping all views 100% e-ink compatible (zero client-side JavaScript). It also improves archive/PDF scanning reliability and Docker support.

### 🔧 What's Fixed & Hardened

- **E-Ink-Safe HTTP Security Headers**: Disabled `X-Powered-By` and added `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and a strict Content Security Policy (`script-src 'none'`) across user and admin servers.
- **Reverse Proxy Guard**: Made `trust proxy` opt-in via configuration (`TRUST_PROXY` / `trustProxy`).
- **Authentication & Route Validation**: Strengthened session/auth handling, input type guards, and path/hostname validation across user and admin routes.
- **SQLite Permissions & Concurrency**: Enforced `0600` permissions on the SQLite database and its `-wal`/`-shm` files, added `busy_timeout = 5000`, and ensured clean database shutdown.
- **Scanner & Docker PDF Support**: Improved ZIP/archive reading, metadata extraction, and scan scheduling reliability, and included `poppler-utils` in the Docker runtime image.
- **E-Ink UI Refinements**: Updated HTML escaping and server-rendered user/admin templates for consistent e-ink rendering.

### ⬆️ Upgrade Notes

- **Reverse Proxy**: Set `trustProxy` in your configuration if running behind a reverse proxy.
