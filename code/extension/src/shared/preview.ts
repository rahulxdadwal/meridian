// captureVisibleTab operates on a window. Never attach the workspace or
// another active tab's pixels to a source read from the background.
export async function capturePreview(tabId: number, url: string) {
  try {
    const before = await chrome.tabs.get(tabId);
    if (!before.active || before.url !== url) return;
    const image = await chrome.tabs.captureVisibleTab(before.windowId, {
      format: 'png',
    });
    const after = await chrome.tabs.get(tabId);
    if (after.active && after.windowId === before.windowId && after.url === url)
      return image;
  } catch {
    // A missing preview must not prevent local indexing.
  }
}
