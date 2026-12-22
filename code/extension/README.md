# Meridian research workspace

Meridian is a local-first Chrome extension for collecting research, organizing a spatial map and searching saved material with on-device embeddings.

## Setup

Use Node.js 22.12+ (validated with Node 24.11.1) and npm. From this directory:

```sh
npm ci
npm run assets:prepare
npm run build
```

Setup needs internet access to install dependencies and download the pinned public model. Runtime inference needs no internet, backend, API key or account.

The preparation script downloads `Xenova/all-MiniLM-L6-v2` at revision `751bff37182d3f1213fa05d7196b954e230abad9`, verifies every model file against `assets.lock.json`, and copies the matching WASM glue and binary from the installed ONNX Runtime. Downloads are written atomically; rerunning skips verified model files. The build checks integrity before bundling. Build never downloads assets.

Model files, runtime copies, dependencies, build output, caches and test output are excluded by this directory's `.gitignore`. Commit the source, manifests and lockfiles, not those generated files. Your teammates run the same preparation command after cloning.

## Load and use

Open chrome://extensions, enable Developer mode, choose Load unpacked and select the built dist directory. Open Meridian from the extension toolbar.

1. Right-click a web page or the Meridian toolbar icon and choose **Save page to Meridian map**. The current page stays open while Meridian extracts text and indexes it locally. A brief message confirms the save or tells you the URL is already on your map. Click the toolbar icon normally to open the map.
2. Use **Add source** for deep indexing, a URL, Markdown, HTML, text or a PDF with selectable text. Scans require OCR first.
3. Follow the lines between related sources. Click a card’s link count or open **Related** in the reader to see the closest matches. Use the map’s link count to switch between **Broad**, **Balanced** (default), and **Strong**. Each source contributes up to three matches. Meridian compares meaning and shared terms across titles, headings, and body text. Direct references, views of the same resource, specific URL sections, and matching distinctive titles take priority across all sites. The strength control filters topic matches. Open **Related** to see why two sources are linked.
4. Search by concept and inspect the matching passages. Pin cards to keep their positions during reorganization.
5. Export the workspace as JSON for restoration or save an HTML archive for reading.

Meridian checks existing and new sources locally. New web captures keep lookup keys for up to 256 article links without opening their destinations. Older captures still match on their saved text, visible URLs and titles. Links hidden behind anchor text in older captures require a fresh capture to be detected.

PDF.js runs locally. The layout worker uses UMAP for four or more cards and circular placement for smaller sets, followed by spring relaxation. On startup, Meridian removes unpinned previews older than seven days from OPFS and IndexedDB. This leaves document text and embeddings intact.

## Upgrading and recovering a workspace

Keep a JSON backup before changing versions. After upgrading from a word-based index, choose **Import & export → Rebuild search index** once. Meridian reads the saved text locally and keeps the original cards, pins and indexing modes. Leave the workspace open until the rebuild finishes. The previous index stays available until the replacement commits.

- **Capture** uses an exact matching open tab for a pasted address. Otherwise Meridian fetches the address. When you save a page manually a second time, confirm to update it or cancel to keep the previous copy. Quick capture skips existing pages.
- **Deep Focus** uses up to 256 MiniLM tokens per passage and overlaps by up to 50 tokens within a block. Lightweight combines the passage vectors into one normalized vector. Longer sources can take more time to index.
- **JSON import** validates the bundle before writing. The import replaces matching document IDs and their index entries together. Other sources remain. Preview images stay local and are excluded from backups.
- **HTML archives** contain the saved document text and map. They work without JavaScript. Treat both export formats as private files.
- **Delete workspace data** removes all saved sources, indexes and previews, including pinned previews. Removing old previews alone keeps pinned previews and all saved text.

## Verification

Run `npm run browser:install` once and then `npm test`. This verifies the assets, type-checks the extension, builds the production bundle and runs Playwright. The offline PDF workflow covers import, reload, semantic search and JSON export. URL capture requires network access for uncached pages.

Run `npm run benchmark` to measure a synthetic workspace of 200 cards and 2,000 passages in a disposable offline Chromium profile. The median of 11 retrievals excludes query inference. The frame rate samples animation callbacks during simulated zoom. Storage measurements compare signed-byte component arrays with Float32 arrays and exclude metadata, text, model files and database overhead.
