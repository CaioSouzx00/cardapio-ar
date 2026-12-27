import type { AllowedCaptureMimeType, CapturePhotoMetadataInput } from "@cardapio/contracts";

export type LocalDraftPhoto = {
  slotKey: string;
  blob: Blob;
  mimeType: AllowedCaptureMimeType;
  byteSize: number;
  width: number;
  height: number;
  metadata: CapturePhotoMetadataInput;
};

export type CaptureDraftRecord = {
  dishId: string;
  serverCaptureId: string | null;
  checklistConfirmed: boolean;
  activeSlotKey: string | null;
  photos: Record<string, LocalDraftPhoto>;
  updatedAt: string;
};

export interface CaptureDraftStore {
  load(dishId: string): Promise<CaptureDraftRecord | null>;
  save(draft: CaptureDraftRecord): Promise<void>;
  remove(dishId: string): Promise<void>;
}

const DB_NAME = "cardapio_capture_drafts";
const STORE_NAME = "drafts";
const DB_VERSION = 1;

function openCaptureDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "dishId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
}

export class IndexedDbCaptureDraftStore implements CaptureDraftStore {
  private readonly memoryFallback = new Map<string, CaptureDraftRecord>();

  private hasIndexedDb(): boolean {
    return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
  }

  private async runTransaction<T>(
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await openCaptureDb();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = operation(tx.objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
      tx.oncomplete = () => db.close();
    });
  }

  async load(dishId: string): Promise<CaptureDraftRecord | null> {
    if (!this.hasIndexedDb()) {
      return this.memoryFallback.get(dishId) ?? null;
    }
    try {
      const result = await this.runTransaction<CaptureDraftRecord | undefined>(
        "readonly",
        (store) => store.get(dishId),
      );
      return result ?? this.memoryFallback.get(dishId) ?? null;
    } catch {
      return this.memoryFallback.get(dishId) ?? null;
    }
  }

  async save(draft: CaptureDraftRecord): Promise<void> {
    if (!this.hasIndexedDb()) {
      this.memoryFallback.set(draft.dishId, draft);
      return;
    }
    try {
      await this.runTransaction("readwrite", (store) => store.put(draft));
      // Avoid retaining large photo Blobs in JS heap when IndexedDB succeeds.
      this.memoryFallback.delete(draft.dishId);
    } catch {
      this.memoryFallback.set(draft.dishId, draft);
    }
  }

  async remove(dishId: string): Promise<void> {
    this.memoryFallback.delete(dishId);
    if (!this.hasIndexedDb()) return;
    try {
      await this.runTransaction("readwrite", (store) => store.delete(dishId));
    } catch {
      // Ignore cleanup errors when IndexedDB is restricted.
    }
  }
}

export const defaultCaptureDraftStore = new IndexedDbCaptureDraftStore();
