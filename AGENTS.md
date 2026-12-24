# Working on FeedReader

FeedReader is a private reader for a single Google Workspace user. The source repository is public.

## Project map

1. `src/index.ts` starts the loopback HTTP server, serves the compiled web assets and schedules refreshes.
2. `src/app.ts` defines the library API. Register protected endpoints after the authentication middleware in `src/auth.ts`.
3. `src/db.ts` owns SQLite tables and writes. Preserve saved articles, read status and timestamps across refreshes and schema changes.
4. `src/network.ts` checks destinations and pins the resolved public address on each request. Keep feed discovery, redirects, metadata and media requests on this path.
5. `src/parse.ts`, `src/sync.ts` and `src/media.ts` handle feeds, OPML, fetch scheduling and thumbnail caching. The command line importer is in `tools/import.ts`.
6. `web/main.tsx` controls the library views, navigation and shortcuts. Use `web/timeline.ts` for selection, incoming articles, automatic loading and position restoration. Keep article mutations ordered through `web/writes.ts`. Reader, subscription management and sign in live in separate components.
7. `src/health.ts` handles feed replacement previews. Protect the current address from stale refreshes and keep unavailable feeds editable without a network call.
8. `src/subscriptions.ts` handles organization, pause, import previews and discovery. Keep recommendations local and require an explicit choice before subscribing.
9. `src/reading.ts` owns article extraction, synced positions and moodboards. Initialize it before `src/collections.ts` so the SQLite FTS5 index includes full stories. Keep read state separate from muted and paused visibility.
10. `web/collections.tsx` controls search, smart folders and mute rules. `web/ReaderBody.tsx` and `web/Gallery.tsx` manage articles and photos. `web/photos.ts` keeps each photo in a fixed frame so nothing on screen moves while images load. `web/LibraryTools.tsx` handles boards and statistics.
11. `web/sync.ts` synchronizes reading state. `web/offline.ts` manages downloads and ordered replay. `tools/build.ts` generates the shell asset list for `web/worker.ts`. Offline access must honor session expiry and never serve a private response after an authentication rejection.

## Local workflow

Use Bun and commit the lockfile with dependency changes. Build with `bun run build` before starting the server. Use `bun run dev` for backend development and rebuild the interface when changing web files. Use `bun run start` for production.

Run `bun run check`, `bun test` and `bun run build` before publishing. Exercise changed interactions in a browser at desktop and mobile widths. Test destructive actions against an isolated copy. Check restoring a position beyond the first batch and ensure only deliberate downward scrolling marks stories read. Check unread counts after a refresh, a visit to Archives and a return to the folder. Test offline changes against a local fixture with the server stopped, then verify replay after reconnecting. The automated tests use temporary databases and simulated Google responses.

## Data and access

Keep real addresses, subscriptions, deployment details, session identifiers, OAuth files, credentials, database files and screenshots with personal data out of Git. Use fictional examples in tests and documentation. Keep public copy focused on FeedReader without naming other reader services.

Keep the exact email and Workspace domain checks, PKCE, state, nonce, signature validation, secure cookies and origin checks. Do not add a login bypass. Use a separate test environment when verifying sessions.

Treat all external XML, HTML, links and images as untrusted. Keep article markup on the sanitizer allowlist. Do not log full feed URLs, callback query strings or token responses. Bound network work and keep failed subscriptions recoverable.

Preserve a quiet dark interface, visible focus states, reduced motion support and keyboard access. Keep the mobile navigation and reader usable at narrow widths.
