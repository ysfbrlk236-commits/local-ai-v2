/**
 * Tema sayfasındaki "Çizimlerim" için IndexedDB deposu.
 *
 * Pixel art, sprite ve animasyonlu GIF gibi dosyalar Blob olarak saklanır.
 * localStorage metin için tasarlandı; görseller orada şişer. Her kayıt
 * kendi anahtarıyla tutulur, böylece tek tek silinebilir.
 */

export type DrawingKind = "png" | "jpeg" | "webp" | "gif" | "svg";

export interface StoredDrawing {
  id: number;
  name: string;
  kind: DrawingKind;
  blob: Blob;
  createdAt: number;
}

const DB_NAME = "studio-drawings";
const STORE = "drawings";

/** Bu boyuttan büyük çizim reddedilir; menü için gereksiz büyük dosya. */
export const MAX_DRAWING_BYTES = 20 * 1024 * 1024;

export function drawingKindOf(file: { type: string; name: string }): DrawingKind | null {
  const type = file.type.toLowerCase();
  if (type === "image/png" || /\.png$/i.test(file.name)) return "png";
  if (type === "image/jpeg" || /\.(jpe?g)$/i.test(file.name)) return "jpeg";
  if (type === "image/webp" || /\.webp$/i.test(file.name)) return "webp";
  if (type === "image/gif" || /\.gif$/i.test(file.name)) return "gif";
  if (type === "image/svg+xml" || /\.svg$/i.test(file.name)) return "svg";
  return null;
}

function open(): Promise<IDBDatabase | null> {
  const idb = globalThis.indexedDB;
  if (!idb) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = idb.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB açılamadı."));
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest,
): Promise<T | null> {
  const db = await open();
  if (!db) return null;
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result as T);
      tx.onerror = () => reject(tx.error ?? new Error("Çizim kaydedilemedi."));
      tx.onabort = () => reject(tx.error ?? new Error("Çizim kaydı iptal edildi."));
    });
  } finally {
    db.close();
  }
}

/** Çizim eklenince/silinince yayılır; pet kartı listesini tazeler. */
export const DRAWINGS_CHANGED = "studio-drawings-changed";

function announce(): void {
  globalThis.dispatchEvent?.(new Event(DRAWINGS_CHANGED));
}

export async function listDrawings(): Promise<StoredDrawing[]> {
  try {
    const items = await run<StoredDrawing[]>("readonly", (store) => store.getAll());
    return (items ?? []).sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function addDrawing(file: File): Promise<void> {
  const kind = drawingKindOf(file);
  if (!kind) throw new Error("Yalnızca PNG, JPG, WebP, GIF ya da SVG eklenebilir.");
  if (file.size > MAX_DRAWING_BYTES) {
    throw new Error(`Dosya çok büyük (en fazla ${Math.round(MAX_DRAWING_BYTES / 1024 / 1024)} MB).`);
  }
  const record: Omit<StoredDrawing, "id"> = { name: file.name, kind, blob: file, createdAt: Date.now() };
  await run("readwrite", (store) => store.add(record));
  announce();
}

export async function removeDrawing(id: number): Promise<void> {
  await run("readwrite", (store) => store.delete(id));
  announce();
}
