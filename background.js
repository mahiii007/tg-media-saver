chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "tgms-download" || typeof message.url !== "string") return;

  // Blob URLs belong to the Telegram page context, so the content script handles those.
  if (!/^https?:\/\//i.test(message.url)) {
    respond({ ok: false, error: "This media URL cannot be downloaded by the extension." });
    return;
  }

  chrome.downloads.download(
    { url: message.url, filename: safeFilename(message.filename), conflictAction: "uniquify" },
    (downloadId) => {
      if (chrome.runtime.lastError) respond({ ok: false, error: chrome.runtime.lastError.message });
      else respond({ ok: true, downloadId });
    }
  );
  return true;
});

function safeFilename(value) {
  const name = String(value || "telegram-video.mp4")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .trim()
    .slice(0, 150);
  return name || "telegram-video.mp4";
}
