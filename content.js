(() => {
  const ROOT_ID = "tgms-panel";
  const seen = new WeakSet();
  let panel;
  let list;

  function mount() {
    if (document.getElementById(ROOT_ID)) return;
    panel = document.createElement("section");
    panel.id = ROOT_ID;
    panel.innerHTML = `
      <button class="tgms-toggle" type="button" aria-expanded="false">Save videos <span class="tgms-count">0</span></button>
      <div class="tgms-body" hidden>
        <header><strong>Videos in this chat</strong><button class="tgms-close" type="button" aria-label="Close">Close</button></header>
        <p class="tgms-hint">Only media already loaded in your Telegram session appears here.</p>
        <ul class="tgms-list"></ul>
        <p class="tgms-empty">Open a chat and scroll to a video to find it here.</p>
      </div>`;
    document.documentElement.append(panel);
    list = panel.querySelector(".tgms-list");
    panel.querySelector(".tgms-toggle").addEventListener("click", toggle);
    panel.querySelector(".tgms-close").addEventListener("click", toggle);
  }

  function toggle() {
    const body = panel.querySelector(".tgms-body");
    const open = body.hidden;
    body.hidden = !open;
    panel.querySelector(".tgms-toggle").setAttribute("aria-expanded", String(open));
  }

  function discover() {
    if (!panel?.isConnected) mount();
    document.querySelectorAll("video").forEach((video) => {
      if (seen.has(video)) return;
      const url = video.currentSrc || video.src || video.querySelector("source")?.src;
      if (!url) return;
      seen.add(video);
      addVideo(video, url);
    });
  }

  function addVideo(video, url) {
    const item = document.createElement("li");
    const title = document.createElement("span");
    const filename = filenameFor(url);
    title.textContent = video.getAttribute("aria-label") || filename;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Download";
    button.addEventListener("click", () => download(url, button, filename));
    item.append(title, button);
    list.prepend(item);
    panel.querySelector(".tgms-empty").hidden = true;
    panel.querySelector(".tgms-count").textContent = String(list.children.length);
  }

  async function download(url, button, filename) {
    button.disabled = true;
    button.textContent = "Starting...";
    if (url.startsWith("blob:")) {
      saveBlobUrl(url, button);
      return;
    }

    let pageError = "";
    try {
      const parsed = new URL(url, location.href);
      if (parsed.origin === location.origin && parsed.pathname.includes("/k/stream/")) {
        const result = await downloadInPage(parsed.href, filename, button);
        if (result?.cancelled) {
          button.textContent = "Canceled";
          button.disabled = false;
          return;
        }
        button.textContent = "Check downloads";
        button.disabled = false;
        return;
      }
    } catch (error) {
      pageError = error?.message || String(error);
    }

    // Other media URLs use Chrome's normal download manager.
    try {
      const parsed = new URL(url, location.href);
      if (parsed.origin === location.origin && parsed.protocol === "https:" &&
          !parsed.pathname.includes("/k/stream/")) {
        const file = await fetchInRanges(parsed.href, (percent) => {
          button.textContent = `Downloading ${percent}%`;
        });
        saveBlobUrl(URL.createObjectURL(file), button, filename, true);
        return;
      }
    } catch (error) {
      console.info("TG Media Saver: range download unavailable; using browser download", error);
    }

    startBrowserDownload(url, button, filename, pageError);
  }

  function downloadInPage(url, filename, button) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Timed out waiting for Telegram Web")), 30 * 60 * 1000);
      const onProgress = (event) => {
        if (event.detail?.id === id) button.textContent = `Downloading ${event.detail.percent}%`;
      };
      const onResult = (event) => {
        if (event.detail?.id !== id) return;
        if (event.detail.cancelled) finish(null, true);
        else if (event.detail.ok) finish(null);
        else finish(new Error(event.detail.error || "Telegram Web could not download this media"));
      };
      const finish = (error, cancelled = false) => {
        clearTimeout(timer);
        window.removeEventListener("tgms:download-progress", onProgress);
        window.removeEventListener("tgms:download-result", onResult);
        if (error) reject(error);
        else resolve({ cancelled });
      };
      window.addEventListener("tgms:download-progress", onProgress);
      window.addEventListener("tgms:download-result", onResult);
      window.dispatchEvent(new CustomEvent("tgms:download-request", { detail: { id, url, filename } }));
    });
  }

  async function fetchInRanges(url, onProgress) {
    // Telegram's stream route may cap each response. Use its returned range
    // to align later requests, while asking for no more than an 8 MiB probe.
    const probe = await fetch(url, {
      headers: { Range: "bytes=0-8388607" },
      credentials: "include",
      cache: "no-store"
    });
    const contentRange = probe.headers.get("Content-Range") || "";
    const match = contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    if (probe.status !== 206 || !match || Number(match[1]) !== 0) {
      throw new Error("Server does not support byte ranges");
    }
    const firstEnd = Number(match[2]);
    const total = Number(match[3]);
    if (!Number.isSafeInteger(total) || total < 1 || total > 350 * 1024 * 1024) {
      throw new Error("File is too large for in-memory chunk assembly");
    }
    if (firstEnd < 0 || firstEnd >= total || firstEnd + 1 > 8 * 1024 * 1024) {
      throw new Error("Invalid segment size from server");
    }
    const firstSegment = await probe.arrayBuffer();
    const chunkSize = firstSegment.byteLength;
    if (chunkSize !== firstEnd + 1 || (total > chunkSize && chunkSize < 64 * 1024)) {
      throw new Error("Invalid segment size from server");
    }

    const chunks = [firstSegment];
    let loaded = firstSegment.byteLength;
    const count = Math.ceil(total / chunkSize);
    onProgress(Math.min(99, Math.floor((loaded / total) * 100)));
    for (let first = 1; first < count; first += 4) {
      const indexes = Array.from({ length: Math.min(4, count - first) }, (_, i) => first + i);
      const batch = await Promise.all(indexes.map(async (index) => {
        const start = index * chunkSize;
        const end = Math.min(start + chunkSize, total) - 1;
        const response = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}` },
          credentials: "include",
          cache: "no-store"
        });
        const received = (response.headers.get("Content-Range") || "").match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
        if (response.status !== 206 || !received || Number(received[1]) !== start ||
            Number(received[2]) !== end || Number(received[3]) !== total) {
          throw new Error("A media chunk did not match the requested byte range");
        }
        return response.arrayBuffer();
      }));
      batch.forEach((part) => {
        chunks.push(part);
        loaded += part.byteLength;
      });
      onProgress(Math.min(99, Math.floor((loaded / total) * 100)));
    }
    if (loaded !== total) throw new Error("Downloaded size did not match the media size");
    onProgress(100);
    return new Blob(chunks, { type: "video/mp4" });
  }

  function saveBlobUrl(url, button, filename, revoke = false) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    if (revoke) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    button.textContent = "Check downloads";
    button.disabled = false;
  }

  function startBrowserDownload(url, button, filename, pageError = "") {
    chrome.runtime.sendMessage(
      { type: "tgms-download", url, filename },
      (result) => {
        if (chrome.runtime.lastError || !result?.ok) {
          button.disabled = false;
          button.textContent = "Retry";
          const fallbackError = result?.error || chrome.runtime.lastError?.message || "Download failed";
          button.title = pageError ? `Telegram page download: ${pageError}; browser fallback: ${fallbackError}` : fallbackError;
          return;
        }
        button.textContent = pageError ? "Browser download started" : "Downloading";
        button.disabled = false;
      }
    );
  }

  function filenameFor(url) {
    try {
      const parsed = new URL(url, location.href);
      const streamPath = parsed.pathname.split("/stream/")[1];
      if (streamPath) {
        const media = JSON.parse(decodeURIComponent(streamPath));
        if (media.fileName) return media.fileName;
      }
      const lastPart = parsed.pathname.split("/").filter(Boolean).pop();
      if (lastPart && /\.(mp4|webm|mov|mkv)$/i.test(lastPart)) return decodeURIComponent(lastPart);
    } catch (_) {}
    return `telegram-video-${Date.now()}.mp4`;
  }

  mount();
  new MutationObserver(discover).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src"]
  });
  discover();
})();
