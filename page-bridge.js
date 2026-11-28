(() => {
  const REQUEST = "tgms:download-request";
  const RESULT = "tgms:download-result";
  const PROGRESS = "tgms:download-progress";
  const MAX_SIZE = 350 * 1024 * 1024;
  const CHUNK_SIZE = 8 * 1024 * 1024;

  window.addEventListener(REQUEST, (event) => {
    const detail = event.detail || {};
    if (!detail.id || typeof detail.url !== "string") return;
    download(detail.url, detail.filename, detail.id).then(
      () => emit(RESULT, { id: detail.id, ok: true }),
      (error) => emit(RESULT, {
        id: detail.id,
        ok: false,
        cancelled: error?.name === "AbortError",
        error: error?.message || String(error)
      })
    );
  });

  async function download(rawUrl, filename, requestId) {
    const url = new URL(rawUrl, location.href);
    if (url.origin !== location.origin || !url.pathname.includes("/k/stream/")) {
      throw new Error("This is not a Telegram Web stream URL");
    }

    const metadata = streamMetadata(url);
    // Larger downloads go straight to disk instead of retaining hundreds of
    // megabytes in memory. The picker is opened before any network awaits so
    // the click's user activation is still available.
    let fileHandle = null;
    if (metadata?.size > MAX_SIZE) {
      if (typeof window.showSaveFilePicker !== "function") {
        throw new Error("This browser cannot stream large files to disk");
      }
      fileHandle = await window.showSaveFilePicker({
        suggestedName: safeFilename(filename || metadata.fileName)
      });
    }

    const probe = await fetch(url.href, {
      headers: { Range: "bytes=0-" },
      credentials: "include",
      cache: "no-store"
    });
    const range = (probe.headers.get("Content-Range") || "").match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
    if (probe.status !== 206 || !range || Number(range[1]) !== 0) {
      throw new Error(`Telegram stream did not accept a byte-range request (HTTP ${probe.status})`);
    }

    const firstEnd = Number(range[2]);
    const total = Number(range[3]);
    if (!Number.isSafeInteger(total) || total < 1 || firstEnd >= total || firstEnd + 1 > CHUNK_SIZE) {
      throw new Error("Telegram returned an invalid or oversized media range");
    }
    if (total > MAX_SIZE && !fileHandle) {
      throw new Error("This file is over 350 MiB; retry to choose a save location");
    }
    const first = await probe.arrayBuffer();
    const segmentSize = first.byteLength;
    if (segmentSize !== firstEnd + 1) throw new Error("Telegram returned an incomplete first range");

    const writer = fileHandle ? await fileHandle.createWritable() : null;
    const parts = writer ? null : [first];
    let received = first.byteLength;
    const count = Math.ceil(total / segmentSize);
    emit(PROGRESS, { id: requestId, percent: Math.floor(received / total * 100) });
    try {
      if (writer) await writer.write(first);
      for (let index = 1; index < count; index += 4) {
        const indexes = Array.from({ length: Math.min(4, count - index) }, (_, offset) => index + offset);
        const batch = await Promise.all(indexes.map(async (partIndex) => {
          const start = partIndex * segmentSize;
          const end = Math.min(start + segmentSize, total) - 1;
          const response = await fetch(url.href, {
            headers: { Range: `bytes=${start}-${end}` },
            credentials: "include",
            cache: "no-store"
          });
          const actual = (response.headers.get("Content-Range") || "").match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
          if (response.status !== 206 || !actual || Number(actual[1]) !== start ||
              Number(actual[2]) !== end || Number(actual[3]) !== total) {
            throw new Error(`Telegram returned an unexpected media range at byte ${start}`);
          }
          return response.arrayBuffer();
        }));
        for (const part of batch) {
          if (writer) await writer.write(part);
          else parts.push(part);
          received += part.byteLength;
        }
        emit(PROGRESS, { id: requestId, percent: Math.min(99, Math.floor(received / total * 100)) });
      }
      if (received !== total) throw new Error(`Downloaded ${received} of ${total} bytes`);
      if (writer) {
        await writer.close();
        return;
      }

      const mediaType = probe.headers.get("Content-Type") || "video/mp4";
      const objectUrl = URL.createObjectURL(new Blob(parts, { type: mediaType }));
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = safeFilename(filename || metadata?.fileName);
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (error) {
      if (writer) await writer.abort().catch(() => {});
      throw error;
    }
  }

  function streamMetadata(url) {
    try {
      const encoded = url.pathname.split("/stream/")[1];
      const value = JSON.parse(decodeURIComponent(encoded || ""));
      return { size: Number(value.size) || 0, fileName: value.fileName || "" };
    } catch (_) {
      return null;
    }
  }

  function safeFilename(value) {
    return String(value || `telegram-video-${Date.now()}.mp4`)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
      .slice(0, 150);
  }

  function emit(type, detail) {
    window.dispatchEvent(new CustomEvent(type, { detail }));
  }
})();
