# FeedReader

FeedReader is a personal RSS and Atom reader built with Bun, TypeScript, React, [Forma UI](https://xcrap.github.io/forma-ui/) and SQLite. A single Bun process serves the interface, checks subscriptions and stores your library on disk.

## Reading

Today shows unread articles published since midnight in your browser's time zone. Highlights picks a recent unread story with a photo from each of several sources. Use the arrows to cycle through them. All articles collects unread stories across active feeds, including older posts.

Choose list, grid, five column grid or compact view. The five column grid lines up photo covers and starts each row at the left. It uses fewer columns on smaller screens. Select an image or headline to open the story. Choose **View photo** from article actions to browse the gallery with the arrow keys or a swipe. More articles appear automatically as you approach the end. On your next visit, FeedReader reopens the last collection at the same article. Click the current folder again to jump to the beginning.

Today, All articles and folders open with unread stories by default. Select **Archives** to browse stories you have already read, then **Unread** to return. Search includes both groups. In Today, both Archives and search stay within the current day. If every story is read, the collection opens with just the **Archives** button. Finishing the last story while scrolling leaves that screen in place until you navigate away.

Right click an article to open **Article actions** beside the pointer, or select the three dots to open the menu beside that button. Choose **Mark read** or **Mark unread** to change its status without opening the story. You can also save the story to a board, manage its offline copy or view its photo.

FeedReader prepares smaller covers for up to 2,400 images across subscriptions, even when the browser is closed. It keeps a private image cache in SQLite and trims it to 384 MiB and 14 days during refresh. The browser also preloads covers around each folder's reading position unless data saving is enabled. Opening an article starts loading its inline photos. The reader holds each photo's space open, so the text stays in place while they arrive.

Set **Mark as read on scroll** in **Settings** to choose the default for your library. Open **Folder preferences** beside a folder title to change it for that folder and its feeds, along with layout, sort order and unread filter. Existing folders keep any previously saved scroll setting. Choose **Use default** to make a folder follow the library setting again.

FeedReader syncs preferences, the last collection and reading positions across devices. **Continue reading** returns to the last unfinished article at the saved paragraph. For stories without paragraph breaks, the reader saves how far you scrolled through the text.

**Refresh feeds** shows new articles as they arrive. An empty list also fills automatically during background checks. While you read, background updates wait behind a small notice so you keep your place. Select the notice to go to the first arrival in your chosen order. Search stays within the current collection. Use **Advanced search** to search the whole active library by title, article text, folder, publication, read status, bookmark or date. The text index includes the feed version and any full article already fetched.

Open an article to read its publisher's text and inline photos. When a feed only provides a summary, **Full article** tries to extract the text from the public page. FeedReader sanitizes the result and caches it for a day before checking again. If the page cannot be read, the feed version remains available. **Read original** opens the publisher's page. If loading fails, use Retry. FeedReader adds the article to reading history once it loads. Bookmarks, reading history and unread status persist in SQLite.

With **Mark as read on scroll** enabled, scrolling a story completely past the top marks it as read. Reaching the end also marks the final visible stories as read. If everything fits on one screen, scroll down once to finish it. Only stories you open appear in Recently read. With Unread only enabled, stories you scroll past stay in place until you change views or reset the filter.

Click the number beside a folder or an individual feed to mark its unread stories as read. This works from any view. Undo restores the previous unread items.

## Library tools

1. **Daily digest** picks up to 12 stories from the last 24 hours. It favors fresh articles, varies folders and publications, and includes only one story from each duplicate group.
2. **Advanced search** lets you save a smart folder or mute keywords. A comma separates alternative phrases. Preview the matches before saving. Muting hides matches from normal views and counts. Select **Include muted articles** to search hidden stories, or use **Manage** to see them, edit rules or turn them off. Read status stays intact.
3. **Duplicate groups** in **Manage** shows coverage from different sources that share a link or a long matching headline. The sources button on a story opens its group. Each article retains its own bookmark and read status.
4. **Moodboards** collect articles, gallery photos and quotes. Select text in the reader to save a quote. Give the board a name and add an optional note. A clip keeps its title, link, quote, note and any photo you explicitly clipped if you later remove the feed.
5. **Reading statistics** counts opened, saved and read stories in the current library. Read includes scrolling and bulk actions. Select a publication to see its articles.

## Offline reading

Choose **Save offline** from article actions or the reader. In **Daily digest**, choose **Save digest offline** to download the current selection. The count excludes stories already on this device. You can follow the progress and retry individual failures.

To download the extracted text, open **Full article** first. If you already saved a summary, open the story from its feed while connected, choose **Full article**, then **Upgrade offline copy**. The summary stays available until the new copy is saved.

The **Offline** view opens the version saved on this device, even while connected. Unavailable images may be missing. Bookmarks, read status and your place in the article sync when the connection returns.

Offline reading requires HTTPS or localhost, service workers and available browser storage. Only download on a trusted device. The browser stores selected stories and photos locally. Access follows the current session expiry. Sign out clears these downloads. Removing a local copy leaves the online article intact.

## Keyboard shortcuts

| Shortcut                  | Action                                           |
| :------------------------ | :----------------------------------------------- |
| Command K, Control K or / | Search titles, sources and excerpts              |
| J                         | Open the first visible story or move to the next |
| K                         | Move to the previous story                       |
| S                         | Toggle the bookmark in the reader                |
| M                         | Toggle read status in the reader                 |
| F                         | Toggle focus mode in the timeline or reader      |
| N                         | Go to the next folder with unread articles       |
| Left or right arrow       | Previous or next article or gallery photo        |
| Escape                    | Close the current dialog                         |

## Setup

Use Bun 1.4 or newer with SQLite FTS5 support. From the project directory, run the following commands.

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

FeedReader checks the verified email and the hosted domain in Google's signed identity token. A personal Gmail account lacks the required Workspace domain. Sign in uses only the openid and email scopes. Local sessions expire after seven days. Sign out revokes the active session.

Build the interface and start the development server.

```sh
bun run build
bun run dev
```

Open [localhost:3999](http://localhost:3999). Rebuild after editing the interface. For production set an HTTPS origin, update the registered callback, run `bun run build` and use `bun run start` behind a reverse proxy to `127.0.0.1:3999`. Forward the complete path and query string. Keep the data directory private and persistent.

## Subscriptions

Select **Add feed** and enter a site or direct feed address. Choose an existing folder or enter a new name. In **Settings**, select a subscription to rename it, change its address, move it or remove it. Removal deletes that feed's articles and bookmarks.

**Add feed** includes **Discover feeds**. FeedReader ranks a small catalogue on your server using titles and folders of opened and saved stories. Preview a publication before subscribing. Reading history stays on your server.

Select **Organize** in **Settings** to move several feeds, rename a folder, or pause and resume subscriptions. Pausing hides a source from the active timeline and stops scheduled checks. Bookmarks and history remain available. Folder renames carry over saved filters, preferences and reading positions.

For a publisher without usable XML, FeedReader can also read a public WordPress posts endpoint or a photo section with illustrated links dated in the URL. Section entries use the visible headline, summary and image. Read original takes you to the publisher. These sources depend on the publisher keeping its current format.

Feed health distinguishes a successful connection from a recently published article. It shows when a source has no articles or its newest article is over 90 days old.

Use **Settings** and select **Unavailable** to see failed sources, reasons and the last successful check when known. Retry one source or all failed feeds. You can rename and move a source while it is offline. When changing its address, preview the new feed before saving. FeedReader keeps bookmarks and reading history with that subscription.

Import or export subscriptions in OPML from Settings. The import preview lists new subscriptions, duplicates and invalid addresses before you confirm. For an initial import from disk, run `bun run import /path/to/subscriptions.opml`. The importer keeps one folder per unique address and skips duplicates. OPML carries subscriptions only. To back up articles and reading history, use the SQLite backup command on `data/library.sqlite` and protect the resulting file.

While running, FeedReader checks active feeds about every 15 minutes. Where supported, publishers can confirm that a feed is unchanged without sending the articles again. Temporary failures retry after five minutes, doubling the wait up to 12 hours. Other failures retry after 12 hours. A publisher can request a longer wait of up to seven days. You can still retry manually at any time.

Each source retains its newest 300 entries plus opened or bookmarked stories. The reader fetches publisher images and may request recent article pages for missing preview metadata. It accepts public HTTP and HTTPS sources on standard ports with IPv4 connectivity.

## Checks

```sh
bun run check
bun test
bun run build
bun run --bun fui check -i 'web/**/*.tsx' --json
bun run test:browser
bun audit
```

Tests use temporary in memory databases and a simulated identity provider. No Google credentials or personal subscription files are needed. The browser suite requires Google Chrome and the compiled interface. It uses isolated desktop and mobile contexts, stops a temporary loopback server to exercise offline reading, and checks replay after reconnecting.

The build uses Forma's compiler to include styles for the components used in the interface. If the compiler cannot run, the build warns and bundles the full stylesheet. Both versions work offline.

The lockfile pins the HTML parser dependencies. The Bun patch restores the `isTag` export that Cheerio Select and CSS Select expect from `domutils`. Recheck whether the patch is needed when upgrading Cheerio.
