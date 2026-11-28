# TG Media Saver

A local Chrome extension that adds a video list to Telegram Web. It works with video media already loaded in your signed-in Telegram Web session. It has no account, subscription, analytics, remote API, or Node.js backend.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the component map and complete download flow.

## Architecture preview

GitHub renders Mermaid diagrams directly in Markdown previews. This is the short version of the [full architecture guide](ARCHITECTURE.md):

```mermaid
flowchart TD
    A["Chrome loads manifest"] --> B["Telegram Web matches"]
    B --> C["page-bridge.js starts in page world"]
    B --> D["content.js mounts panel"]
    D --> E["Observer finds loaded video"]
    E --> F["User clicks Download"]
    F --> G{"Media URL type"}

    G -->|Blob URL| H["Click browser download link"]
    G -->|Telegram stream| I["Page bridge fetches byte ranges"]
    I --> J{"Over 350 MiB?"}

    J -->|No| K["Assemble Blob in memory"]
    J -->|Yes| L["Choose file and write chunks to disk"]

    G -->|Other HTTP URLs| M["Chrome downloads fallback"]

    K --> N["Download saved"]
    L --> N
    H --> N
    M --> N
```

## Install

1. In Chrome desktop, open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select this `tg-media-saver` folder, the one containing `manifest.json`.
3. Open or refresh `https://web.telegram.org/` and sign in to Telegram normally.

Chrome needs permission to run on `web.telegram.org` and to manage downloads.

After changing the extension files, click **Reload** on its card in `chrome://extensions`, then refresh the Telegram tab.

## Download a video

1. Open a chat and scroll until the video is loaded in the page. Playing it can help Telegram load its media source.
2. Click **Save videos** in the lower-right corner of Telegram Web.
3. Click **Download** next to the video.
4. For videos larger than 350 MiB, choose a save location when Chrome opens the file picker. Smaller videos are assembled in memory and downloaded through the browser.

For regular downloads, press **Ctrl+J** in Chrome to see their status. Large videos are saved to the location you chose.

## Troubleshooting

- **The panel is missing:** Check that the extension is enabled, then reload it at `chrome://extensions` and refresh the Telegram tab.
- **The list is empty:** Open a chat and scroll to the video so Telegram loads it. The extension only lists video elements currently present in the page.
- **A download fails:** Retry after the video is playable. Hover over the **Retry** button to see the reported error. Telegram may change its stream behavior or the browser may lack space or support for large-file saving.
- **The large-file picker was canceled:** Click **Download** again and choose a destination.

## Limits

- The extension does not sign in to Telegram, find unloaded media, bypass protected content, or defeat Telegram access controls.
- Telegram may expose media through temporary blob URLs or change its page structure, which can make a video unavailable to download.
- `/k/stream/` videos up to 350 MiB are assembled in memory. Larger files are written in chunks to a user-selected file through Chrome's File System Access API, so they need available disk space and a browser that supports that API. This large-file path is intended for Chrome desktop.
- Other media URLs use Chrome's normal download manager.
