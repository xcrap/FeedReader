# Folio

Folio is a personal RSS and Atom reader built with Bun, TypeScript, React and SQLite. A single Bun process serves the interface, checks subscriptions and stores your library on disk.

## Reading

Today brings together articles published since midnight in your browser's time zone. Highlights picks a recent illustrated story from each of several sources. Use the arrows to cycle through them. All articles includes older posts.

Choose list, grid or compact view. More articles appear automatically as you approach the end. On your next visit, Folio reopens the last collection at the same article. Click the current folder again to jump to the beginning.

Folders open with unread stories by default. Select **Archives** to browse stories you have already read, then **Unread** to return. Folder search includes both groups. If every story is read, the folder opens with just the **Archives** button. Finishing the last story while scrolling leaves that screen in place until you navigate away.

Folio prepares smaller covers for up to 2,400 images across subscriptions, even when the browser is closed. It keeps a private image cache in SQLite and trims it to 384 MiB and 14 days during refresh. The browser also preloads covers around each folder's reading position unless data saving is enabled. Opening an article starts loading its inline photos.

Open **Folder preferences** beside a folder title to choose its layout, sort order, unread filter and whether scrolling marks stories as read. These settings apply to the folder and its individual feeds. Preferences and scroll positions stay in this browser.

New articles wait behind a small notice while you read. Select the notice to go to the first arrival in your chosen order. Search stays within the current collection. For a library wide search, select **All articles** first.

Open an article to read its publisher's text and inline photos. Some feeds provide only a summary. Read original opens the publisher's page. If loading fails, use Retry. Folio adds the article to reading history once it loads. Bookmarks, reading history and unread status persist in SQLite.

Scrolling a story completely past the top marks it as read. Reaching the end also marks the final visible stories as read. If everything fits on one screen, scroll down once to finish it. Only stories you open appear in Recently read. With Unread only enabled, stories you scroll past stay in place until you change views or reset the filter.

Click the number beside a folder or an individual feed to mark its unread stories as read. This works from any view. Undo restores the previous unread items.

| Shortcut                  | Action                                           |
| :------------------------ | :----------------------------------------------- |
| Command K, Control K or / | Search titles, sources and excerpts              |
| J                         | Open the first visible story or move to the next |
| K                         | Move to the previous story                       |
| S                         | Toggle the bookmark in the reader                |
| M                         | Toggle read status in the reader                 |
| Escape                    | Close the current dialog                         |

## Setup

Use Bun 1.4 or newer. From the project directory, run the following commands.

```sh
bun install --frozen-lockfile
cp .env.example .env
chmod 600 .env
```

Create a dedicated Web application client in [Google Auth Platform](https://console.cloud.google.com/auth/clients). Use an internal Google Workspace audience. Register the exact browser origin followed by `/auth/google/callback` as a redirect URI. For local development the full URI is `http://localhost:3999/auth/google/callback`.

Set these values in the private `.env` file.

| Variable             | Purpose                                             |
| :------------------- | :-------------------------------------------------- |
| AUTH_PUBLIC_URL      | Browser origin, including the scheme and any port   |
| ALLOWED_EMAIL        | The one Google Workspace address allowed to sign in |
| DISPLAY_NAME         | Optional name shown in the sidebar                  |
| GOOGLE_CLIENT_ID     | Web client identifier                               |
| GOOGLE_CLIENT_SECRET | Web client secret                                   |
| PORT                 | Local HTTP port, default 3999                       |

Folio checks the verified email and the hosted domain in Google's signed identity token. A personal Gmail account lacks the required Workspace domain. Sign in uses only the openid and email scopes. Local sessions expire after seven days. Sign out revokes the active session.

Build the interface and start the development server.

```sh
bun run build
bun run dev
```

Open [localhost:3999](http://localhost:3999). Rebuild after editing the interface. For production set an HTTPS origin, update the registered callback, run `bun run build` and use `bun run start` behind a reverse proxy to `127.0.0.1:3999`. Forward the complete path and query string. Keep the data directory private and persistent.

## Subscriptions

Select **Add feed** and enter a site or direct feed address. Choose an existing folder or enter a new name. In **Settings**, select a subscription to rename it, change its address, move it or remove it. Removal deletes that feed's articles and bookmarks.

For a publisher without usable XML, Folio can also read a public WordPress posts endpoint or a photo section with illustrated links dated in the URL. Section entries use the visible headline, summary and image. Read original takes you to the publisher. These sources depend on the publisher keeping its current format.

Feed health distinguishes a successful connection from a recently published article. It shows when a source has no articles or its newest article is over 90 days old.

Use **Settings** and select **Unavailable** to see failed sources, reasons and the last successful check when known. Retry one source or all failed feeds. You can rename and move a source while it is offline. When changing its address, preview the new feed before saving. Folio keeps bookmarks and reading history with that subscription.

Import or export subscriptions in OPML from Settings. For an initial import from disk, run `bun run import /path/to/subscriptions.opml`. The importer keeps one folder per unique address and skips duplicates. OPML carries subscriptions only. To back up articles and reading history, use the SQLite backup command on `data/library.sqlite` and protect the resulting file.

While running, Folio checks active feeds about every 15 minutes. Unavailable feeds remain in the library and retry every 12 hours. Refresh requests an earlier check. Each source retains its newest 300 entries plus opened or bookmarked stories. The reader fetches publisher images and may request recent article pages for missing preview metadata. It accepts public HTTP and HTTPS sources on standard ports with IPv4 connectivity.

## Checks

```sh
bun run check
bun test
bun run build
bun audit
```

Tests use temporary in memory databases and a simulated identity provider. No Google credentials or personal subscription files are needed.
