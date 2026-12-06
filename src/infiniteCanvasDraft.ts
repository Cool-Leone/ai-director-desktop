import type { ReferenceCanvas2d, ReferenceCanvasItem } from "./canvasTypes";

export function videoHistory(item: ReferenceCanvasItem) {
  const history = item.generatedVideoHistory ?? [];
  return item.generatedVideoPath && !history.some(entry => entry.path === item.generatedVideoPath)
    ? [...history, { path: item.generatedVideoPath, createdAt: 0 }] : history;
}

export function addGeneratedVideo(item: ReferenceCanvasItem, path: string, createdAt: number): ReferenceCanvasItem {
  return { ...item, generatedVideoPath: path, generatedVideoHistory: [{ path, createdAt }, ...videoHistory(item).filter(entry => entry.path !== path)] };
}

let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (!database) database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("aidy-infinite-canvas-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drafts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Canvas draft database is blocked"));
  }).catch(error => { database = undefined; throw error; });
  return database;
}

export function referenceCanvasDraftKey(projectId: string, chapterId: string, shotId: string): string {
  return JSON.stringify([projectId, chapterId, shotId]);
}

export async function readReferenceCanvasDraft(key: string): Promise<ReferenceCanvas2d | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction("drafts", "readonly").objectStore("drafts").get(key);
    request.onsuccess = () => resolve(request.result as ReferenceCanvas2d | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function writeReferenceCanvasDraft(key: string, canvas: ReferenceCanvas2d): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("drafts", "readwrite");
    transaction.objectStore("drafts").put(canvas, key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("Canvas draft transaction aborted"));
  });
}

export async function patchReferenceCanvasDraftVideo(key: string, id: string, path: string, createdAt: number): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("drafts", "readwrite");
    const store = transaction.objectStore("drafts");
    const request = store.get(key);
    request.onsuccess = () => {
      const canvas = request.result as ReferenceCanvas2d | undefined;
      if (!canvas?.items.some(item => item.id === id && item.type === "video-generation")) return;
      store.put({ ...canvas, updatedAt: Math.max(Date.now(), (canvas.updatedAt ?? 0) + 1), items: canvas.items.map(item => item.id === id ? addGeneratedVideo(item, path, createdAt) : item) }, key);
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("Canvas draft transaction aborted"));
  });
}
