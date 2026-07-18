// IndexedDB persistence: projects (JSON) + audio PCM (Float32Array channel blobs).

import type { Project, AudioFileMeta } from './model';
import { serializeProject, deserializeProject } from './model';

const DB_NAME = 'wave-daw';
const DB_VER = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(db => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export interface ProjectListItem { id: string; name: string; modified: number; }

export async function listProjects(): Promise<ProjectListItem[]> {
  const all = await tx<{ id: string; json: string }[]>('projects', 'readonly', s => s.getAll() as IDBRequest<{ id: string; json: string }[]>);
  return all.map(r => {
    const p = JSON.parse(r.json) as Project;
    return { id: p.id, name: p.name, modified: p.modified };
  }).sort((a, b) => b.modified - a.modified);
}

export async function saveProjectRecord(p: Project): Promise<void> {
  p.modified = Date.now();
  await tx('projects', 'readwrite', s => s.put({ id: p.id, json: serializeProject(p) }));
}

export async function loadProjectRecord(id: string): Promise<Project | null> {
  const r = await tx<{ id: string; json: string } | undefined>('projects', 'readonly', s => s.get(id) as IDBRequest<{ id: string; json: string } | undefined>);
  return r ? deserializeProject(r.json) : null;
}

export async function deleteProjectRecord(id: string): Promise<void> {
  await tx('projects', 'readwrite', s => s.delete(id));
}

// Audio PCM storage. Key: `${projectId}/${fileId}` -> { key, meta, blobs: Blob[] } one blob per channel.

export async function saveAudioPcm(projectId: string, meta: AudioFileMeta, channels: Float32Array[]): Promise<void> {
  const blobs = channels.map(ch => new Blob([new Float32Array(ch).buffer]));
  await tx('audio', 'readwrite', s => s.put({ key: `${projectId}/${meta.id}`, meta, blobs }));
}

export async function loadAudioPcm(projectId: string, fileId: string): Promise<{ meta: AudioFileMeta; channels: Float32Array[] } | null> {
  const r = await tx<{ key: string; meta: AudioFileMeta; blobs: Blob[] } | undefined>('audio', 'readonly', s => s.get(`${projectId}/${fileId}`) as IDBRequest<any>);
  if (!r) return null;
  const channels = await Promise.all(r.blobs.map(async b => new Float32Array(await b.arrayBuffer())));
  return { meta: r.meta, channels };
}

export async function deleteProjectAudio(projectId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction('audio', 'readwrite');
    const s = t.objectStore('audio');
    const req = s.getAllKeys();
    req.onsuccess = () => {
      for (const k of req.result as string[]) if (k.startsWith(projectId + '/')) s.delete(k);
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
