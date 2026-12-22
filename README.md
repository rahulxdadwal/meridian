# Meridian

[Meridian v1.2.0](https://github.com/rahulxdadwal/meridian/releases/tag/v1.2.0) · [Portfolio case study](https://rahulxdadwal.github.io/portfolio/meridian.html)

**Search your saved research by meaning, then explore related sources on a map.**

Meridian is a Chrome extension for the moment you remember an idea but forget which paper or tab it came from. It indexes webpages, PDFs, Markdown and snippets on your device. You can search saved material offline without an account or API key.

**[Download v1.2.0 for Chrome](https://github.com/rahulxdadwal/meridian/releases/download/v1.2.0/meridian-v1.2.0.zip)** · [Installation](#install-in-chrome) · [Build from source](#build-from-source)

![Meridian research map with Network partitions pinned and linked to Replication logs and Leader elections. Vector search sits apart.](assets/v1.2.0/map.png)

### What changed in v1.2.0

- **Save a page without switching tabs.** Right-click a page and choose **Save page to Meridian map**.
- **Follow related sources.** Select the link count on a map card to see which sources connect and why. Use **Broad**, **Balanced** or **Strong** to filter topic matches.
- **Jump to a matching passage.** Open a Deep Focus search result to read the relevant passage in context.
- **Search older workspaces.** If a restored backup lacks a search index, choose **Import & export** and then **Rebuild search index**.

## From a question to a source

![Search results for “How does a cluster choose a new leader after a failure?” rank Network partitions first, followed by Replication logs and Leader elections.](assets/v1.2.0/search.png)

*In this four-note workspace, the top match describes how a majority can elect a replacement. The passage never uses the words “cluster” or “failure” from the query.*

## Install in Chrome

1. Download and extract **[meridian-v1.2.0.zip](https://github.com/rahulxdadwal/meridian/releases/download/v1.2.0/meridian-v1.2.0.zip)**. Keep the extracted folder somewhere permanent.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder containing `manifest.json`.
4. Open **Meridian** from Chrome’s Extensions menu.

> [!TIP]
> **Upgrading?** Export your workspace as JSON first. Replace the files in the existing extension folder and click **Reload** on the Meridian card in Chrome.

## Try a search

Click **Add source**, then choose **Markdown Document** and **Deep Focus**. Give the note the title *Network partitions*, paste the following text and click **Save source**.

> A partition can isolate the old leader from its followers. Only the majority side can safely elect a replacement.

In the search box, ask *How does a cluster choose a new leader after a failure?* Select the result to inspect the saved passage. The cosine score measures similarity to your query. It doesn’t tell you whether the passage is correct.

| What you’re saving | Mode | How Meridian searches |
| --- | --- | --- |
| Short notes, snippets or bookmarks | Lightweight | Compares your query with a single vector representing each document. |
| Papers, articles or long notes | Deep Focus | Searches overlapping passages so a relevant section can surface even when the rest of the document covers other topics. |

![The Passages tab highlights the matching sentence about how a majority can elect a replacement.](assets/v1.2.0/passage.png)

Use **Document** to read the extracted text or **Passages** to see the passages indexed for search. Select the pin on a card to keep the source in place on the map.

## Explore the map

Add a few more sources and select **Reorganize map**. With four or more cards, Meridian uses UMAP to place related sources near one another. Drag a card to move it, pin it to keep its position, or click it to inspect the source.

<details>
<summary>See which notes connect to Network partitions</summary>

Choose **Broad** from the map’s link count, then select the link count on *Network partitions* to see its two related notes.

![The Related tab for Network partitions shows Replication logs and Leader elections with their topic similarity scores.](assets/v1.2.0/related.png)

</details>

## Data and offline use

- **Network access.** The release includes the embedding model and runtime. Search and local file imports work offline. Fetching a new web address requires a connection.
- **PDFs.** Meridian extracts selectable text and keeps page references. Run OCR on image-only scans before importing them.
- **Backups.** In **Import & export**, choose **Export Workspace JSON** for a restorable copy or **Export Standalone HTML Archive** for offline reading. Back up before clearing extension data or uninstalling.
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

The test command verifies model files, checks TypeScript, builds the extension and runs Playwright. The [test suite](code/extension/tests/) covers offline PDF import, passage search, map navigation, backup validation and index rebuilding.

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
