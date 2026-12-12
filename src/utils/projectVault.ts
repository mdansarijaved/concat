import type { EditorState, MediaItem } from '../types/editor';
import { loadProjectFromStorage } from './projectStorage';
import { uid } from './timecode';

const DB_NAME = 'concat_studio_vault_v1';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_MEDIA = 'mediaBlobs';
const STORE_META = 'meta';
const OPFS_MEDIA_DIR = 'concat-vault-media';

export interface StoredProjectSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  clipCount: number;
  mediaCount: number;
  lastPlayheadTime: number;
  thumbnailUrl?: string;
}

export interface StoredProjectRecord extends StoredProjectSummary {
  state: EditorState;
}

interface StoredMediaMetaRecord {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  storageKind: 'opfs' | 'idb';
  blob?: Blob;
  savedAt: number;
}

export interface VaultStorageEstimate {
  usageBytes: number;
  quotaBytes: number;
  persisted: boolean;
  opfsSupported: boolean;
}

export interface RehydratedProjectResult {
  state: EditorState;
  restoredCount: number;
  offlineCount: number;
  createdBlobUrls: string[];
}

let dbPromise: Promise<IDBDatabase> | null = null;
let persistRequested = false;

function hasIndexedDB(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function hasOPFS(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

async function requestPersistentStorageOnce(): Promise<void> {
  if (persistRequested || typeof navigator === 'undefined' || !navigator.storage?.persist) return;
  persistRequested = true;
  try {
    await navigator.storage.persist();
  } catch {
    // ignore if browser declines silently
  }
}

function openVaultDB(): Promise<IDBDatabase> {
  if (!hasIndexedDB()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this browser'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        const store = db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('Failed to open IndexedDB vault'));
    };
  });

  return dbPromise;
}

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

async function getOpfsMediaDir(): Promise<FileSystemDirectoryHandle | null> {
  if (!hasOPFS()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_MEDIA_DIR, { create: true });
  } catch {
    return null;
  }
}

/**
 * Persists a user-imported local File/Blob into the browser's private disk vault (OPFS primary,
 * IndexedDB Blob fallback) so it survives closing the tab and returning days or weeks later.
 */
export async function saveMediaFileToVault(
  mediaId: string,
  file: File | Blob,
  fileName: string
): Promise<{ storageKind: 'opfs' | 'idb'; storageKey: string; fileSize: number; mimeType: string } | null> {
  if (typeof window === 'undefined') return null;
  void requestPersistentStorageOnce();

  const mimeType = file.type || 'application/octet-stream';
  const fileSize = file.size || 0;

  // Primary: Origin Private File System (zero JS heap spike, multi-GB 4K friendly, works across Chrome/Safari/Firefox)
  const dir = await getOpfsMediaDir();
  if (dir) {
    try {
      const fileHandle = await dir.getFileHandle(mediaId, { create: true });
      const writable = await fileHandle.createWritable();
      if (typeof file.stream === 'function') {
        await file.stream().pipeTo(writable);
      } else {
        await writable.write(file);
        await writable.close();
      }
      if (hasIndexedDB()) {
        const db = await openVaultDB();
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        const meta: StoredMediaMetaRecord = {
          id: mediaId,
          name: fileName,
          mimeType,
          size: fileSize,
          storageKind: 'opfs',
          savedAt: Date.now(),
        };
        tx.objectStore(STORE_MEDIA).put(meta);
        await idbTxDone(tx);
      }
      return { storageKind: 'opfs', storageKey: mediaId, fileSize, mimeType };
    } catch {
      // Fall through cleanly to IndexedDB Blob store
    }
  }

  // Fallback: IndexedDB native Blob storage
  if (hasIndexedDB()) {
    try {
      const db = await openVaultDB();
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      const record: StoredMediaMetaRecord = {
        id: mediaId,
        name: fileName,
        mimeType,
        size: fileSize,
        storageKind: 'idb',
        blob: file,
        savedAt: Date.now(),
      };
      tx.objectStore(STORE_MEDIA).put(record);
      await idbTxDone(tx);
      return { storageKind: 'idb', storageKey: mediaId, fileSize, mimeType };
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Re-opens a persisted local file from OPFS or IndexedDB and creates a fresh, disk-backed blob: URL.
 */
export async function loadMediaUrlFromVault(
  storageKey: string,
  preferredKind?: 'opfs' | 'idb'
): Promise<{ url: string; file: Blob; storageKind: 'opfs' | 'idb' } | null> {
  if (typeof window === 'undefined' || !storageKey) return null;

  const tryOpfs = async () => {
    const dir = await getOpfsMediaDir();
    if (!dir) return null;
    try {
      const handle = await dir.getFileHandle(storageKey, { create: false });
      const file = await handle.getFile();
      if (!file || file.size === 0) return null;
      return { url: URL.createObjectURL(file), file, storageKind: 'opfs' as const };
    } catch {
      return null;
    }
  };

  const tryIdb = async () => {
    if (!hasIndexedDB()) return null;
    try {
      const db = await openVaultDB();
      const tx = db.transaction(STORE_MEDIA, 'readonly');
      const rec = await idbReq<StoredMediaMetaRecord | undefined>(
        tx.objectStore(STORE_MEDIA).get(storageKey)
      );
      if (rec?.blob && rec.blob.size > 0) {
        return { url: URL.createObjectURL(rec.blob), file: rec.blob, storageKind: 'idb' as const };
      }
      return null;
    } catch {
      return null;
    }
  };

  if (preferredKind === 'idb') {
    return (await tryIdb()) || (await tryOpfs());
  }
  return (await tryOpfs()) || (await tryIdb());
}

/**
 * Prepares EditorState for persistence (IndexedDB or .concat.json):
 * strips ephemeral blob: URLs while preserving storageKind/storageKey, thumbnails, waveforms,
 * and EVERY timeline clip so nothing is ever lost across reloads.
 */
export function serializeStateForVault(state: EditorState): EditorState {
  const cleanMedia: MediaItem[] = state.mediaLibrary.map((m) => {
    const isEphemeralBlob = Boolean(m.url && m.url.startsWith('blob:'));
    if (!isEphemeralBlob) {
      return {
        ...m,
        offline: m.offline || undefined,
      };
    }
    return {
      ...m,
      url: '',
      thumbnailUrl: m.thumbnailUrl?.startsWith('blob:') ? undefined : m.thumbnailUrl,
      storageKey: m.storageKey || m.id,
      offline: undefined,
    };
  });

  return {
    ...state,
    mediaLibrary: cleanMedia,
  };
}

/**
 * Restores fresh disk-backed blob: URLs for all vaulted media items in a loaded project.
 * Any user media not present in the local vault (e.g. a .concat.json opened on another machine)
 * is marked `offline: true` while preserving all timeline clips, cuts, and effects for 1-click relinking.
 */
export async function rehydrateProjectMedia(state: EditorState): Promise<RehydratedProjectResult> {
  const createdBlobUrls: string[] = [];
  let restoredCount = 0;
  let offlineCount = 0;

  const mediaLibrary = await Promise.all(
    state.mediaLibrary.map(async (item): Promise<MediaItem> => {
      // Built-in / server-hosted / inline data URLs are already live
      if (
        item.url &&
        !item.url.startsWith('blob:') &&
        (item.url.startsWith('/') || item.url.startsWith('http') || item.url.startsWith('data:'))
      ) {
        return { ...item, offline: false };
      }

      // Built-in synthesized demo speech clips intentionally have no file URL
      if (!item.url && !item.storageKey && !item.storageKind && item.subCategory === 'speech') {
        return { ...item, offline: false };
      }

      const key = item.storageKey || item.id;
      const preferred = item.storageKind === 'opfs' || item.storageKind === 'idb' ? item.storageKind : undefined;
      const loaded = await loadMediaUrlFromVault(key, preferred);
      if (loaded) {
        createdBlobUrls.push(loaded.url);
        restoredCount++;
        return {
          ...item,
          url: loaded.url,
          thumbnailUrl:
            item.thumbnailUrl && !item.thumbnailUrl.startsWith('blob:')
              ? item.thumbnailUrl
              : item.kind === 'image'
              ? loaded.url
              : item.thumbnailUrl,
          storageKind: loaded.storageKind,
          storageKey: key,
          offline: false,
        };
      }

      // Missing from local browser vault -> keep clip intact and mark Offline for 1-click Relink!
      offlineCount++;
      return {
        ...item,
        url: '',
        offline: true,
      };
    })
  );

  return {
    state: {
      ...state,
      mediaLibrary,
    },
    restoredCount,
    offlineCount,
    createdBlobUrls,
  };
}

function computeSummaryFields(
  id: string,
  state: EditorState,
  lastPlayheadTime: number,
  createdAt: number,
  updatedAt: number
): StoredProjectSummary {
  const activeSeq =
    state.sequences.find((s) => s.id === state.activeSequenceId) || state.sequences[0];
  let maxEnd = 0;
  let clipCount = 0;
  if (activeSeq) {
    clipCount = activeSeq.clips.length;
    for (const c of activeSeq.clips) {
      const end = c.startTime + c.duration;
      if (end > maxEnd) maxEnd = end;
    }
  }
  const mediaMap = new Map(state.mediaLibrary.map((m) => [m.id, m]));
  const firstVideoClip = activeSeq?.clips.find((c) => c.type === 'video' && c.mediaId);
  const firstVideoMedia = firstVideoClip?.mediaId ? mediaMap.get(firstVideoClip.mediaId) : undefined;
  const fallbackMedia = state.mediaLibrary.find((m) => m.thumbnailUrl);
  const thumbnailUrl = firstVideoMedia?.thumbnailUrl || fallbackMedia?.thumbnailUrl;

  return {
    id,
    name: state.projectName || 'Untitled Project',
    createdAt,
    updatedAt,
    duration: Math.max(0, maxEnd),
    width: activeSeq?.width || 3840,
    height: activeSeq?.height || 2160,
    fps: activeSeq?.fps || 60,
    clipCount,
    mediaCount: state.mediaLibrary.length,
    lastPlayheadTime: Math.max(0, lastPlayheadTime),
    thumbnailUrl,
  };
}

export async function setActiveProjectId(projectId: string): Promise<void> {
  if (!hasIndexedDB()) return;
  const db = await openVaultDB();
  const tx = db.transaction(STORE_META, 'readwrite');
  tx.objectStore(STORE_META).put({ key: 'activeProjectId', value: projectId });
  await idbTxDone(tx);
}

export async function getActiveProjectId(): Promise<string | null> {
  if (!hasIndexedDB()) return null;
  try {
    const db = await openVaultDB();
    const tx = db.transaction(STORE_META, 'readonly');
    const row = await idbReq<{ key: string; value: string } | undefined>(
      tx.objectStore(STORE_META).get('activeProjectId')
    );
    return row?.value || null;
  } catch {
    return null;
  }
}

/**
 * Commits a project snapshot to IndexedDB and marks it as the active project.
 */
export async function saveProjectToVault(
  projectId: string,
  state: EditorState,
  lastPlayheadTime = 0,
  existingCreatedAt?: number
): Promise<StoredProjectSummary> {
  const now = Date.now();
  const cleanState = serializeStateForVault(state);
  let createdAt = existingCreatedAt ?? now;

  if (hasIndexedDB()) {
    const db = await openVaultDB();
    if (!existingCreatedAt) {
      try {
        const readTx = db.transaction(STORE_PROJECTS, 'readonly');
        const prev = await idbReq<StoredProjectRecord | undefined>(
          readTx.objectStore(STORE_PROJECTS).get(projectId)
        );
        if (prev?.createdAt) createdAt = prev.createdAt;
      } catch {
        // ignore
      }
    }

    const summary = computeSummaryFields(projectId, cleanState, lastPlayheadTime, createdAt, now);
    const record: StoredProjectRecord = { ...summary, state: cleanState };

    const tx = db.transaction([STORE_PROJECTS, STORE_META], 'readwrite');
    tx.objectStore(STORE_PROJECTS).put(record);
    tx.objectStore(STORE_META).put({ key: 'activeProjectId', value: projectId });
    await idbTxDone(tx);
    return summary;
  }

  return computeSummaryFields(projectId, cleanState, lastPlayheadTime, createdAt, now);
}

export async function listProjectsInVault(): Promise<StoredProjectSummary[]> {
  if (!hasIndexedDB()) return [];
  try {
    const db = await openVaultDB();
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const all = await idbReq<StoredProjectRecord[]>(tx.objectStore(STORE_PROJECTS).getAll());
    return all
      .map((rec) => ({
        id: rec.id,
        name: rec.name,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        duration: rec.duration,
        width: rec.width,
        height: rec.height,
        fps: rec.fps,
        clipCount: rec.clipCount,
        mediaCount: rec.mediaCount,
        lastPlayheadTime: rec.lastPlayheadTime ?? 0,
        thumbnailUrl: rec.thumbnailUrl,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export async function loadProjectFromVault(projectId: string): Promise<StoredProjectRecord | null> {
  if (!hasIndexedDB()) return null;
  try {
    const db = await openVaultDB();
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const rec = await idbReq<StoredProjectRecord | undefined>(
      tx.objectStore(STORE_PROJECTS).get(projectId)
    );
    return rec || null;
  } catch {
    return null;
  }
}

/**
 * Loads the last active project from IndexedDB on app boot.
 * Seamlessly migrates legacy localStorage projects on first launch if IndexedDB is empty.
 */
export async function loadInitialProjectFromVault(): Promise<StoredProjectRecord | null> {
  if (!hasIndexedDB()) return null;

  const activeId = await getActiveProjectId();
  if (activeId) {
    const active = await loadProjectFromVault(activeId);
    if (active) return active;
  }

  const all = await listProjectsInVault();
  if (all.length > 0) {
    return await loadProjectFromVault(all[0].id);
  }

  // One-time seamless migration from legacy localStorage storage key
  const legacy = loadProjectFromStorage();
  if (legacy) {
    const id = 'proj-primary';
    const summary = await saveProjectToVault(id, legacy, 10.1);
    return { ...summary, state: legacy };
  }

  return null;
}

export async function duplicateProjectInVault(sourceId: string): Promise<StoredProjectRecord | null> {
  const src = await loadProjectFromVault(sourceId);
  if (!src) return null;

  const newId = uid('proj');
  const clonedState: EditorState = {
    ...src.state,
    projectName: `${src.name} Copy`,
  };
  const summary = await saveProjectToVault(newId, clonedState, src.lastPlayheadTime);
  return { ...summary, state: clonedState };
}

/**
 * Garbage-collects OPFS & IndexedDB media blobs no longer referenced by any saved project.
 */
export async function pruneOrphanedVaultMedia(extraProtectedKeys?: Set<string>): Promise<number> {
  if (!hasIndexedDB()) return 0;
  try {
    const db = await openVaultDB();
    const readTx = db.transaction([STORE_PROJECTS, STORE_MEDIA], 'readonly');
    const [projects, mediaRows] = await Promise.all([
      idbReq<StoredProjectRecord[]>(readTx.objectStore(STORE_PROJECTS).getAll()),
      idbReq<StoredMediaMetaRecord[]>(readTx.objectStore(STORE_MEDIA).getAll()),
    ]);

    const referencedKeys = new Set<string>(extraProtectedKeys || []);
    for (const p of projects) {
      for (const m of p.state.mediaLibrary) {
        if (m.storageKey) referencedKeys.add(m.storageKey);
        referencedKeys.add(m.id);
      }
    }

    const orphanIds = mediaRows.map((r) => r.id).filter((id) => !referencedKeys.has(id));
    if (orphanIds.length === 0) return 0;

    const dir = await getOpfsMediaDir();
    for (const id of orphanIds) {
      if (dir) {
        try {
          await dir.removeEntry(id);
        } catch {
          // ignore if not in OPFS
        }
      }
    }

    const delTx = db.transaction(STORE_MEDIA, 'readwrite');
    const mediaStore = delTx.objectStore(STORE_MEDIA);
    for (const id of orphanIds) {
      mediaStore.delete(id);
    }
    await idbTxDone(delTx);
    return orphanIds.length;
  } catch {
    return 0;
  }
}

export async function deleteProjectFromVault(
  projectId: string,
  extraProtectedKeys?: Set<string>
): Promise<void> {
  if (!hasIndexedDB()) return;
  const db = await openVaultDB();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  tx.objectStore(STORE_PROJECTS).delete(projectId);
  await idbTxDone(tx);
  await pruneOrphanedVaultMedia(extraProtectedKeys);
}

export async function getVaultStorageEstimate(): Promise<VaultStorageEstimate> {
  let usageBytes = 0;
  let quotaBytes = 0;
  let persisted = false;
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        usageBytes = est.usage ?? 0;
        quotaBytes = est.quota ?? 0;
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    } catch {
      // ignore
    }
  }
  return {
    usageBytes,
    quotaBytes,
    persisted,
    opfsSupported: hasOPFS(),
  };
}

export function buildPortableProjectJson(state: EditorState): string {
  return JSON.stringify(serializeStateForVault(state), null, 2);
}
