import type {
  CanvasItem,
  DocumentChunk,
  ExtractedDocument,
  QuantizedVector,
} from '../shared/contracts';

const DB_NAME = 'meridian-db';
const DB_VERSION = 1;

export interface WorkspaceRecords {
  documents: ExtractedDocument[];
  canvasItems: CanvasItem[];
  chunks: DocumentChunk[];
  embeddings: QuantizedVector[];
}

const stores = ['documents', 'canvas_items', 'chunks', 'embeddings'];
export function withWorkspaceLock<T>(work: () => Promise<T>) {
  return navigator.locks.request('meridian-place-source', work);
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Workspace update aborted.'));
  });
}

export class MeridianDatabase {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        // Documents Object Store
        if (!db.objectStoreNames.contains('documents')) {
          const docStore = db.createObjectStore('documents', { keyPath: 'id' });
          docStore.createIndex('sourceUrl', 'sourceUrl', { unique: false });
          docStore.createIndex('createdAt', 'createdAt', { unique: false });
        }

        // Chunks Object Store
        if (!db.objectStoreNames.contains('chunks')) {
          const chunkStore = db.createObjectStore('chunks', { keyPath: 'id' });
          chunkStore.createIndex('documentId', 'documentId', { unique: false });
        }

        // Canvas Items Object Store
        if (!db.objectStoreNames.contains('canvas_items')) {
          const canvasStore = db.createObjectStore('canvas_items', { keyPath: 'id' });
          canvasStore.createIndex('status', 'status', { unique: false });
          canvasStore.createIndex('sourceUrl', 'sourceUrl', { unique: false });
        }

        // Quantized Embeddings Object Store
        if (!db.objectStoreNames.contains('embeddings')) {
          const embStore = db.createObjectStore('embeddings', { keyPath: 'id' });
          embStore.createIndex('documentId', 'documentId', { unique: false });
        }

        // Snapshots / Thumbnails Object Store
        if (!db.objectStoreNames.contains('snapshots')) {
          const snapStore = db.createObjectStore('snapshots', { keyPath: 'id' });
          snapStore.createIndex('timestamp', 'timestamp', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        this.dbPromise = null;
        reject(request.error);
      };
    });

    return this.dbPromise;
  }

  // Read all four stores at the same database revision, even during a capture.
  async readWorkspace(): Promise<WorkspaceRecords> {
    const tx = (await this.open()).transaction(stores, 'readonly');
    const [documents, canvasItems, chunks, embeddings] = stores.map(name =>
      tx.objectStore(name).getAll());
    await committed(tx);
    return {
      documents: documents.result, canvasItems: canvasItems.result,
      chunks: chunks.result, embeddings: embeddings.result,
    };
  }

  // Replace only the supplied sources. Delete their previous child records
  // before inserting new ones. add() rejects collisions with unrelated IDs.
  async mergeWorkspace(records: WorkspaceRecords): Promise<void> {
    const tx = (await this.open()).transaction(stores, 'readwrite');
    const done = committed(tx);
    const chunks = tx.objectStore('chunks');
    const vectors = tx.objectStore('embeddings');
    const insert = () => {
      for (const doc of records.documents) tx.objectStore('documents').put(doc);
      for (const card of records.canvasItems) tx.objectStore('canvas_items').put(card);
      for (const chunk of records.chunks) chunks.add(chunk);
      for (const vector of records.embeddings) {
        vectors.add({ ...vector, quantized: new Int8Array(vector.quantized) });
      }
    };
    let pending = records.documents.length * 2;
    if (!pending) return done;
    for (const { id } of records.documents) {
      for (const store of [chunks, vectors]) {
        const keys = store.index('documentId').getAllKeys(id);
        keys.onsuccess = () => {
          for (const key of keys.result) store.delete(key);
          if (--pending === 0) insert();
        };
      }
    }
    return done;
  }

  async replaceIndex(chunks: DocumentChunk[], vectors: QuantizedVector[]) {
    const tx = (await this.open()).transaction(['chunks', 'embeddings'], 'readwrite');
    const passages = tx.objectStore('chunks');
    const embeddings = tx.objectStore('embeddings');
    passages.clear();
    embeddings.clear();
    for (const chunk of chunks) passages.add(chunk);
    for (const v of vectors) embeddings.add({ ...v, quantized: new Int8Array(v.quantized) });
    await committed(tx);
  }

  async clearWorkspace(): Promise<void> {
    const names = [...stores, 'snapshots'];
    const tx = (await this.open()).transaction(names, 'readwrite');
    for (const name of names) tx.objectStore(name).clear();
    await committed(tx);
  }

  async getChunk(id: string): Promise<DocumentChunk | undefined> {
    const tx = (await this.open()).transaction('chunks', 'readonly');
    const req = tx.objectStore('chunks').get(id);
    await committed(tx);
    return req.result;
  }

  async getDocument(id: string): Promise<ExtractedDocument | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly');
      const req = tx.objectStore('documents').get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async listDocuments(): Promise<ExtractedDocument[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('documents', 'readonly');
      const req = tx.objectStore('documents').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async deleteDocument(id: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(
        ['documents', 'chunks', 'canvas_items', 'embeddings', 'snapshots'],
        'readwrite'
      );
      tx.objectStore('documents').delete(id);
      tx.objectStore('canvas_items').delete(id);
      tx.objectStore('snapshots').delete(id);

      // Delete associated chunks
      const chunkStore = tx.objectStore('chunks');
      const chunkIndex = chunkStore.index('documentId');
      const chunkReq = chunkIndex.getAllKeys(id);
      chunkReq.onsuccess = () => {
        for (const key of chunkReq.result) {
          chunkStore.delete(key);
        }
      };

      // Delete associated embeddings
      const embStore = tx.objectStore('embeddings');
      const embIndex = embStore.index('documentId');
      const embReq = embIndex.getAllKeys(id);
      embReq.onsuccess = () => {
        for (const key of embReq.result) {
          embStore.delete(key);
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // --- Chunks Operations ---

  async getChunksByDocumentId(documentId: string): Promise<DocumentChunk[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('chunks', 'readonly');
      const index = tx.objectStore('chunks').index('documentId');
      const req = index.getAll(documentId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // --- Canvas Items Operations ---

  async listCanvasItems(): Promise<CanvasItem[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('canvas_items', 'readonly');
      const req = tx.objectStore('canvas_items').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async updateCanvasItem(id: string, updates: Partial<CanvasItem>): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('canvas_items', 'readwrite');
      const store = tx.objectStore('canvas_items');
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        if (!getReq.result) {
          resolve();
          return;
        }
        const updated = { ...getReq.result, ...updates };
        store.put(updated);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // --- Quantized Embeddings Operations ---

  async listQuantizedVectors(): Promise<QuantizedVector[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('embeddings', 'readonly');
      const req = tx.objectStore('embeddings').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  // --- Storage Metrics ---

  async getStorageStats(): Promise<{
    documentsCount: number;
    canvasItemsCount: number;
    embeddingsCount: number;
    usage: number | undefined;
    quota: number | undefined;
  }> {
    const db = await this.open();
    const { usage, quota } = await navigator.storage.estimate().catch((): StorageEstimate => ({}));
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['documents', 'canvas_items', 'embeddings'], 'readonly');
      const docCountReq = tx.objectStore('documents').count();
      const canvasCountReq = tx.objectStore('canvas_items').count();
      const embCountReq = tx.objectStore('embeddings').count();

      tx.oncomplete = () => {
        const embCount = embCountReq.result;
        resolve({
          documentsCount: docCountReq.result,
          canvasItemsCount: canvasCountReq.result,
          embeddingsCount: embCount,
          usage, quota,
        });
      };
      tx.onerror = () => reject(tx.error);
    });
  }
}

export const db = new MeridianDatabase();
