import { createStore, del, delMany, get, set, update } from 'idb-keyval';

// An image field holds a data URL or a `$blob:<id>` ref. Heavy images are refs: they stay on disk until something
// needs their bytes, so a project opens at once whatever its size.
const blobIdb = createStore('boldbrush-blobs', 'blobs');
const BLOB_PREFIX = '$blob:';
const TRASH_KEY = 'boldbrush_trash';

export function isBlobRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(BLOB_PREFIX);
}

const idOf = (ref: string) => ref.slice(BLOB_PREFIX.length);

export async function putBlob(blob: Blob): Promise<string> {
  const id = crypto.randomUUID();
  await set(id, blob, blobIdb);
  return `${BLOB_PREFIX}${id}`;
}

export async function readBlob(source: string | Blob): Promise<Blob> {
  if (typeof source !== 'string') return source;
  if (!isBlobRef(source)) return (await fetch(source)).blob();
  const blob = await get<Blob>(idOf(source), blobIdb);
  if (!blob) throw new Error('This image is missing from the project storage.');
  return blob;
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function readDataUrl(source: string): Promise<string> {
  return isBlobRef(source) ? blobToDataUrl(await readBlob(source)) : source;
}

// Fields still held as data URLs (an edited mask). A save writes them again only when they changed.
const written = new Map<string, { ref: string; source: string }>();

export async function storeBlob(trackKey: string, source: string): Promise<string> {
  if (isBlobRef(source)) return source;
  const existing = written.get(trackKey);
  if (existing?.source === source) return existing.ref;
  const ref = await putBlob(await readBlob(source));
  written.set(trackKey, { ref, source });
  return ref;
}

export function collectBlobRefs(value: unknown, refs = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (isBlobRef(value)) refs.add(value);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectBlobRefs(item, refs);
  }
  return refs;
}

/** Frees what a save no longer uses, but only at the next start: a cancelled Retry can still bring it back. */
export async function trashRefs(refs: string[]): Promise<void> {
  if (refs.length) await update<string[]>(TRASH_KEY, (trash = []) => [...new Set([...trash, ...refs])]);
}

/** Deletes only refs that were trashed on purpose. An unknown blob is kept: it may be work to recover. */
export async function emptyTrash(liveRefs: Set<string>): Promise<void> {
  const trash = await get<string[]>(TRASH_KEY);
  if (!trash?.length) return;
  await delMany(trash.filter(ref => !liveRefs.has(ref)).map(idOf), blobIdb);
  await del(TRASH_KEY);
}
