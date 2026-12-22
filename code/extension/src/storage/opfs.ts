import type { StoredSnapshot } from '../shared/contracts';

/**
 * Origin Private File System (OPFS) and IndexedDB hybrid snapshot storage.
 * Stores binary screenshot captures (WebP) separated from structured metadata.
 */
export class SnapshotStore {
  private opfsAvailable: boolean | null = null;

  private async checkOpfs(): Promise<boolean> {
    if (this.opfsAvailable !== null) return this.opfsAvailable;
    try {
      if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.getDirectory === 'function') {
        await navigator.storage.getDirectory();
        this.opfsAvailable = true;
      } else {
        this.opfsAvailable = false;
      }
    } catch {
      this.opfsAvailable = false;
    }
    return this.opfsAvailable;
  }

  // Explicit deletion is independent of preview age and pin state.
  async removeFiles(id?: string) {
    if (!(await this.checkOpfs())) return;
    try {
      const root = await navigator.storage.getDirectory();
      if (id === undefined) {
        await root.removeEntry('snapshots', { recursive: true });
      } else {
        const dir = await root.getDirectoryHandle('snapshots');
        await dir.removeEntry(id + '.webp');
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
    }
  }

  async saveSnapshot(id: string, dataUrl: string): Promise<void> {
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const scale = Math.min(1, 960 / bitmap.width);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
    const hasOpfs = await this.checkOpfs();
    if (hasOpfs) {
      try {
        const root = await navigator.storage.getDirectory();
        const snapshotsDir = await root.getDirectoryHandle('snapshots', { create: true });
        const fileHandle = await snapshotsDir.getFileHandle(`${id}.webp`, { create: true });
        const writable = await fileHandle.createWritable();

        await writable.write(blob);
        await writable.close();
        return;
      } catch {
        // Fall back to IndexedDB on OPFS write failure
      }
    }

    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      const record: StoredSnapshot = {
        id,
        dataUrl,
        mimeType: 'image/webp',
        timestamp: Date.now(),
      };
      tx.objectStore('snapshots').put(record);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  async getSnapshot(id: string): Promise<string | undefined> {
    const hasOpfs = await this.checkOpfs();

    if (hasOpfs) {
      try {
        const root = await navigator.storage.getDirectory();
        const snapshotsDir = await root.getDirectoryHandle('snapshots', { create: false });
        const fileHandle = await snapshotsDir.getFileHandle(`${id}.webp`);
        const file = await fileHandle.getFile();
        return URL.createObjectURL(file);
      } catch {
        // Fallback to IndexedDB
      }
    }

    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readonly');
      const req = tx.objectStore('snapshots').get(id);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
      req.onsuccess = () => {
        const record = req.result as StoredSnapshot | undefined;
        resolve(record?.dataUrl);
      };
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * Age-based cleanup: deletes unpinned snapshots older than maxAgeMs (default 7 days).
   */
  async purgeOldSnapshots(pinnedIds: Set<string>, maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<number> {
    const cutoff = Date.now() - maxAgeMs;
    let purgedCount = 0;
    if (await this.checkOpfs()) {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('snapshots', { create: true });
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind !== 'file' || !name.endsWith('.webp') || pinnedIds.has(name.slice(0, -5))) continue;
        const file = await (handle as FileSystemFileHandle).getFile();
        if (file.lastModified < cutoff) {
          await dir.removeEntry(name);
          purgedCount++;
        }
      }
    }

    const db = await this.openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', 'readwrite');
      const store = tx.objectStore('snapshots');
      const req = store.openCursor();

      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const snapshot = cursor.value as StoredSnapshot;
          if (snapshot.timestamp < cutoff && !pinnedIds.has(snapshot.id)) {
            cursor.delete();
            purgedCount++;
          }
          cursor.continue();
        }
      };
      tx.oncomplete = () => { db.close(); resolve(purgedCount); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      req.onerror = () => reject(tx.error);
    });
  }

  private openIdb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('meridian-db', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
}

export const snapshotStore = new SnapshotStore();
