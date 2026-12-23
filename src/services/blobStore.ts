import { createStore, get, set, del, keys } from 'idb-keyval';

const blobIdb = createStore('boldbrush-blobs', 'blobs');
const BLOB_PREFIX = '$blob:';

// Last stored value per field. A ref is reused only while the value is the same.
const storedRefs = new Map<string, { ref: string; source: string | Blob }>();
// Refs of older values, deleted once saved metadata no longer uses them.
const replacedRefs = new Set<string>();

export function isBlobRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(BLOB_PREFIX);
}

export async function storeBlob(trackKey: string, source: string | Blob): Promise<string> {
  // A value that was not loaded yet is already stored.
  if (typeof source === 'string' && isBlobRef(source)) return source;

  const existing = storedRefs.get(trackKey);
  if (existing?.source === source) return existing.ref;

  const id = crypto.randomUUID();
  const blob = typeof source === 'string' ? await (await fetch(source)).blob() : source;
  await set(id, blob, blobIdb);

  const ref = `${BLOB_PREFIX}${id}`;
  storedRefs.set(trackKey, { ref, source });
  if (existing) replacedRefs.add(existing.ref);
  return ref;
}

export async function resolveBlob(value: string): Promise<string> {
  if (!isBlobRef(value)) return value;
  const id = value.slice(BLOB_PREFIX.length);
  const blob = await get<Blob>(id, blobIdb);
  if (!blob) throw new Error(`Blob not found: ${id}`);
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export async function resolveBlobSafe(value: string | null | undefined): Promise<string> {
  if (!value) return '';
  if (!isBlobRef(value)) return value;
  try {
    return await resolveBlob(value);
  } catch {
    return '';
  }
}

export function trackExistingRef(trackKey: string, ref: string, source: string | Blob) {
  if (isBlobRef(ref)) {
    storedRefs.set(trackKey, { ref, source });
  }
}

export async function deleteBlobRefs(refs: string[]): Promise<void> {
  const ids = refs.filter(r => isBlobRef(r)).map(r => r.slice(BLOB_PREFIX.length));
  await Promise.all(ids.map(id => del(id, blobIdb)));
  for (const [key, val] of storedRefs) {
    if (refs.includes(val.ref)) storedRefs.delete(key);
  }
}

export function collectBlobRefs(value: unknown, refs = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (isBlobRef(value)) refs.add(value);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectBlobRefs(item, refs);
  }
  return refs;
}

// Call only after metadata using `liveRefs` is saved. Deletes the blobs of replaced or removed values.
export async function releaseUnusedBlobs(liveRefs: Set<string>): Promise<void> {
  const unused = [...replacedRefs].filter(ref => !liveRefs.has(ref));
  replacedRefs.clear();
  for (const { ref } of storedRefs.values()) {
    if (!liveRefs.has(ref)) unused.push(ref);
  }
  await deleteBlobRefs(unused);
}

export async function cleanupOrphanBlobs(validRefs: Set<string>): Promise<void> {
  const allKeys = await keys(blobIdb) as string[];
  const orphans = allKeys.filter(key => !validRefs.has(`${BLOB_PREFIX}${key}`));
  await Promise.all(orphans.map(key => del(key, blobIdb)));
}
