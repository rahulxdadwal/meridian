# Meridian

Search your research by meaning and arrange related sources on a spatial map. Meridian is a Chrome extension that runs its embedding model on your device and stores your workspace in your browser.

[Download v1.1.0](https://github.com/rahulxdadwal/meridian/releases/download/v1.1.0/meridian-v1.1.0.zip) · [Release notes](https://github.com/rahulxdadwal/meridian/releases/tag/v1.1.0) · [Developer guide](code/extension/README.md)

## Try it in Chrome

1. Extract the release ZIP. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose the folder containing `manifest.json`.
3. Open Meridian and capture a tab or import a PDF, Markdown document or text snippet.
4. Search for a concept and open a result to inspect its source. Pin cards you want to keep in place before reorganizing the map.

For example, save a few papers on distributed databases and search for *how nodes agree after a failure*. Deep Focus indexes overlapping passages so you can compare relevant sections across papers.

## How it works

| Stage | Implementation |
| --- | --- |
| Capture | Readability extracts article text. PDF.js reads selectable text and preserves page numbers. Scans need OCR first. |
| Search | MiniLM runs through ONNX Runtime Web in a dedicated worker. Meridian stores quantized vectors in IndexedDB and ranks matches by cosine similarity. |
| Layout | UMAP projects four or more cards into two dimensions. Spring relaxation reduces overlap while pinned cards stay fixed. |
| Storage | The workspace opens locally and clears unpinned previews older than seven days. Export JSON for restoration or HTML for offline reading. |

The packaged model works offline. Fetching a new webpage requires network access. Export your workspace before removing the extension or clearing browser data.

## Run from source

Use Node.js 22.12 or later. The first setup downloads dependencies, Chromium and the pinned model assets.

```sh
git clone https://github.com/rahulxdadwal/meridian.git
cd meridian/code/extension
npm ci
npm run assets:prepare
npm run browser:install
npm test
```

Load `code/extension/dist` in Chrome. The test command verifies model assets, checks TypeScript, builds the extension and runs Playwright. All 12 tests passed for v1.1.0, including an offline PDF import, reload, semantic search and JSON export.

## Project origins

Rahul Dadwal, Jyotsna Sachdeva and Bisman Singh Rai developed Meridian for the UCS503P software engineering course at Thapar Institute of Engineering and Technology. This standalone repository continues the [course project](https://github.com/rahulxdadwal/UCS503p-202627-MERIDIAN) and preserves its original commit history and attribution.

[Final report](project-report-final/) · [Architecture diagrams](docs/diagrams/) · [MIT license](LICENSE)
