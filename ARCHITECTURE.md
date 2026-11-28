# TG Media Saver: Architecture and execution flow

This document describes the current implementation in this folder. The extension runs locally in Chrome; it has no server or Node.js process.

## Starting point

Chrome reads [`manifest.json`](manifest.json) when the unpacked extension is loaded. The manifest declares the extension's permissions and tells Chrome which scripts to inject on `https://web.telegram.org/*`:

- `page-bridge.js` runs at `document_start` in the Telegram page's **MAIN** JavaScript world.
- `content.js` and `content.css` run at `document_idle`. The JavaScript runs in an isolated extension world and owns the panel and its event handlers.
- `background.js` is a Manifest V3 service worker. Chrome starts it when an extension event needs it; it is used only for the normal-download fallback.

The toolbar action has no popup. The visible extension UI is the floating panel inserted by `content.js` into Telegram Web.

## Components

| File | Runs where | Responsibility |
| --- | --- | --- |
| `manifest.json` | Chrome extension loader | Permissions, URL matching, script worlds, and service worker registration |
| `content.js` | Telegram tab, isolated world | Finds video elements, creates the panel, starts downloads, and displays progress or errors |
| `content.css` | Telegram tab | Styles the panel without changing Telegram's application files |
| `page-bridge.js` | Telegram tab, page MAIN world | Fetches `/k/stream/` ranges in the page context and saves the result |
| `background.js` | Extension service worker | Calls `chrome.downloads.download` for HTTP(S) fallback URLs |
| `README.md` | User documentation | Installation and usage instructions |

## End-to-end flow

```mermaid
flowchart TD
    A[Chrome loads the extension] --> B[Manifest matches Telegram Web]
    B --> C[page-bridge.js installs request listener at document_start]
    B --> D[content.js mounts panel at document_idle]
    D --> E[MutationObserver watches for video elements and src changes]
    E --> F[Video URL and filename are added to panel]
    F --> G[User clicks Download]
    G --> H{URL type}
    H -->|blob:| I[Content script clicks a download link]
    H -->|Telegram /k/stream/| J[Custom DOM event to page bridge]
    J --> K[Parse stream metadata and file size]
    K --> L{Size over 350 MiB?}
    L -->|No| M[Fetch byte ranges and assemble Blob in memory]
    L -->|Yes| N[Open Save File picker and stream ranges to disk]
    M --> O[Create object URL and click download link]
    N --> P[Close file writer]
    O --> Q[Report success to content script]
    P --> Q
    H -->|Other URL| R[Try range fetch for same-origin HTTPS media]
    R -->|Unsupported or failed| S[Send tgms-download message]
    S --> T[Service worker calls Chrome downloads API]
    I --> U[Download finishes or browser reports failure]
    Q --> U
    T --> U
```

### 1. Chrome starts the extension scripts

When a Telegram Web page matches the manifest, Chrome injects the MAIN-world bridge early. It registers a listener for the custom `tgms:download-request` event. Later, once the document is idle, Chrome injects the isolated content script and its CSS.

`content.js` mounts the panel and starts a `MutationObserver` on the document. The observer calls `discover()` when Telegram adds page content or changes a `src` attribute. `discover()` looks for `<video>` elements, chooses `currentSrc`, `src`, or a nested `<source>` URL, and adds each video element once. A `WeakSet` tracks elements already listed. The label is taken from `aria-label` or, for Telegram stream URLs, the filename encoded in the URL metadata.

The script only discovers media represented by video elements in the current page. It does not sign in, enumerate chats, or request unloaded media.

### 2. The user starts a download

Clicking a listed **Download** button calls `download(url, button, filename)` in `content.js`:

1. **`blob:` URL:** the content script creates and clicks an `<a download>` link. The background worker cannot download this kind of page-owned URL.
2. **Telegram `/k/stream/` URL:** the content script creates a request ID, attaches progress/result listeners, and dispatches `tgms:download-request`. The MAIN-world bridge receives the URL and filename. The request ID lets the content script associate progress and completion with the correct button.
3. **Other same-origin HTTPS URL:** `content.js` attempts byte-range fetching and assembles a Blob in memory. This fallback is limited to 350 MiB.
4. **Other HTTP(S) URL, or a failed page/range attempt:** `content.js` sends a `tgms-download` runtime message to the extension service worker.

### 3. Telegram stream downloads

The bridge accepts only a same-origin URL whose path contains `/k/stream/`. It decodes the JSON metadata in that path to read the advertised file size and filename.

For a stream advertised as larger than 350 MiB, it calls Chrome's File System Access API to open a Save File picker before starting network requests. The user-selected file is opened as a writable stream. Smaller streams skip the picker and are assembled in memory.

The bridge then requests `Range: bytes=0-` and checks for a `206` response with a valid `Content-Range`. That first response establishes the total size and the segment size used for subsequent requests. The first range must be no larger than 8 MiB. Remaining byte ranges are fetched in batches of up to four; each response is checked against its requested start, end, and total size.

For a large file, each batch is written to disk in order. At the end, the writer is closed. If a later operation fails, the writer is aborted and the error is sent back to the content script.

For a smaller file, the byte arrays are kept in memory. After all bytes arrive and the received count matches the advertised total, the bridge combines them into a Blob, creates an object URL, and clicks a download link using the Telegram filename.

Progress is sent as `tgms:download-progress` events. The final `tgms:download-result` event contains success, an error, or a cancellation. The content script updates the button and removes its event listeners. It waits up to 30 minutes for a result.

### 4. Chrome downloads fallback

If the page bridge or same-origin range path cannot download a URL, `content.js` asks `background.js` to handle it. The service worker accepts only HTTP(S) URLs, sanitizes the filename, and calls `chrome.downloads.download` with `conflictAction: "uniquify"`. It returns either a download ID or Chrome's runtime error. This path is not used for `blob:` URLs.

The extension does not proxy media through a server. The browser talks to Telegram Web for the stream and writes the resulting file locally.

## How execution ends

- **Stream saved in memory:** the bridge triggers the browser download link, sends a success result, and revokes its temporary object URL after 60 seconds.
- **Large stream saved to disk:** the bridge closes the file writer and sends a success result. The selected file path is controlled by Chrome's picker.
- **Fallback download:** Chrome's downloads API returns a download ID or an error to the content script.
- **Failure/cancel:** the panel button is restored. On fallback failure it becomes **Retry**, with the error available in its tooltip. A canceled Save File picker is shown as **Canceled**.

The bridge's success means that it successfully handed off or closed the file; the extension does not track later completion in Chrome's Downloads page.

## Limits and operational notes

- The extension must be reloaded at `chrome://extensions` after code changes, and the Telegram tab must then be refreshed so Chrome reinjects the scripts.
- Only media already represented by a video element in the open Telegram Web page is listed.
- Telegram stream URLs must continue to support byte-range requests with the expected `Content-Range` headers.
- Large-file saving needs Chrome's File System Access API, a user-selected destination, and enough free disk space. It avoids keeping the entire file in memory, but Telegram and the browser still determine practical transfer limits.
- Telegram may change its Web application or stream format. The extension does not bypass Telegram access controls or retrieve media the page has not loaded.
