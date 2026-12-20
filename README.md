# Meridian

[Meridian v1.1.0](https://github.com/rahulxdadwal/meridian/releases/tag/v1.1.0) · [Portfolio case study](https://rahulxdadwal.github.io/portfolio/meridian.html)

**Search your saved research by meaning, then explore related sources on a map.**

Meridian is a Chrome extension for the moment you remember an idea but forget which paper or tab it came from. It indexes webpages, PDFs, Markdown and snippets on your device. You can search saved material offline without an account or API key.

**[Download v1.1.0 for Chrome](https://github.com/rahulxdadwal/meridian/releases/download/v1.1.0/meridian-v1.1.0.zip)** · [Installation](#install-in-chrome) · [Build from source](#build-from-source)

![Meridian v1.1.0 spatial map with four research notes and controls to reorganize, zoom and reset the view.](assets/meridian-map.png)

### What changed in v1.1.0

- **PDF import** reads compressed PDFs locally and preserves page references.
- **Reorganize Map** uses UMAP for four or more sources and keeps pinned cards in place.
- **Storage cleanup** removes unpinned previews older than seven days when you open the workspace.

## From a question to a source

![Meridian ranks Network partitions, Replication logs and Leader elections for a question about replacing a failed leader.](assets/semantic-search.png)

*In this four-note workspace, the top match describes how a majority can elect a replacement. The passage never uses the words “cluster” or “failure” from the query.*

## Install in Chrome

1. Download and extract **[meridian-v1.1.0.zip](https://github.com/rahulxdadwal/meridian/releases/download/v1.1.0/meridian-v1.1.0.zip)**. Keep the extracted folder somewhere permanent.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open **Meridian** from Chrome’s Extensions menu.

> [!TIP]
> **Upgrading?** Export your workspace as JSON first. Replace the files in the existing extension folder and click **Reload** on the Meridian card in Chrome.

## Try a search

In **Ingestion Station**, choose **Markdown Document** and **Deep Focus Mode**. Give the note the title *Network partitions*, paste the following text and click **Ingest Document**.

> A partition can isolate the old leader from its followers. Only the majority side can safely elect a replacement.

Open **Intent Search** and ask *How does a cluster choose a new leader after a failure?* Select the result to inspect the saved passage. The cosine score measures similarity to your query. It doesn’t tell you whether the passage is correct.

| What you’re saving | Mode | How Meridian searches |
| --- | --- | --- |
| Short notes, snippets or bookmarks | Lightweight | Compares your query with a single vector representing each document. |
| Papers, articles or long notes | Deep Focus | Searches overlapping passages so a relevant section can surface even when the rest of the document covers other topics. |

![The Network partitions result open in the passage inspector beside the search results.](assets/meridian-detail.png)

Use **Structured Blocks** to read the extracted text or **Deep Focus Chunks** to see the passages indexed for search. Select **Pin Card** to keep the source in place on the map.

## Explore the map

Add a few more sources and select **Reorganize Map**. With four or more cards, Meridian uses UMAP to place related sources near one another. Drag a card to move it, pin it to keep its position, or click it to inspect the source.

<details>
<summary>View the spatial map and card library for the sample workspace</summary>

![Four Markdown cards on a spatial map, with Pin, Inspect and Delete controls in the library below.](assets/spatial-map.png)

</details>

## Data and offline use

- **Network access.** The release includes the embedding model and runtime. Search and local file imports work offline. Fetching a new web address requires a connection.
- **PDFs.** Meridian extracts selectable text and keeps page references. Run OCR on image-only scans before importing them.
- **Backups.** In **Export & Storage**, choose **Export Workspace JSON** for a restorable copy or **Export Standalone HTML Archive** for offline reading. Back up before clearing extension data or uninstalling.
- **Preview cleanup.** Opening the workspace removes unpinned previews older than seven days. Saved text and embeddings remain available.

## Build from source

Use Node.js 22.12 or later and npm. Initial setup downloads dependencies and the pinned model assets.

```sh
git clone https://github.com/rahulxdadwal/meridian.git
cd meridian/code/extension
npm ci
npm run assets:prepare
npm run build
```

Load `code/extension/dist` using the [Chrome installation steps](#install-in-chrome).

### Run the tests

From `code/extension`, install Chromium once and run the suite.

```sh
npm run browser:install
npm test
```

The test command verifies model files, checks TypeScript, builds the extension and runs Playwright. [All 12 tests](code/extension/tests/) passed for v1.1.0, including an offline workflow that imports a PDF, reloads the workspace, searches it and exports JSON.

### Source guide

| Component | Where to start |
| --- | --- |
| Page extraction, PDF.js and passage splitting | [Extraction](code/extension/src/extraction/) |
| MiniLM inference through ONNX Runtime Web | [Embedding worker](code/extension/src/workers/embedding.worker.ts) |
| IndexedDB, vector quantization and preview storage | [Storage](code/extension/src/storage/) |
| Cosine ranking and passage aggregation | [Search engine](code/extension/src/search/engine.ts) |
| UMAP projection and collision handling | [Layout](code/extension/src/layout/umap.ts) |
| JSON restoration and HTML archives | [Workspace export](code/extension/src/export/workspace.ts) |

## Credits and license

Rahul Dadwal, Jyotsna Sachdeva and Bisman Singh Rai developed Meridian for the UCS503P software engineering course at Thapar Institute of Engineering and Technology. This standalone repository continues the [course project](https://github.com/rahulxdadwal/UCS503p-202627-MERIDIAN) and preserves its original commit history and attribution.

[Final report](project-report-final/) · [Architecture diagrams](docs/diagrams/) · [MIT license](LICENSE)
