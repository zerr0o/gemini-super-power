import { blobToDataUrl, isBlobRef, readBlob } from './blobStore';

export const THUMBNAIL_MAX_SIDE = 256;
const DISPLAY_MAX_SIDE = 720;
const LIGHT_SOURCE_CHARS = 300_000;
const MAX_CACHED = 80;

interface Scaled { blob: Blob; width: number; height: number }

let worker: Worker | undefined;
let queue: Promise<unknown> = Promise.resolve();

function runWorker(blob: Blob, maxSide: number): Promise<Scaled> {
  return new Promise((resolve, reject) => {
    worker ??= new Worker(new URL('../workers/scale.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Scaled | null>) => {
      if (data) resolve(data);
      else reject(new Error('Unable to read this image.'));
    };
    worker.onerror = () => {
      worker = undefined;
      reject(new Error('Image worker unavailable.'));
    };
    worker.postMessage({ blob, maxSide });
  });
}

/** A small copy, and the size of the original. An 8K image takes about 180 MB once decoded, so they go one by one. */
export function scaleImage(source: string | Blob, maxSide = THUMBNAIL_MAX_SIDE): Promise<Scaled> {
  const result = queue.then(async () => runWorker(await readBlob(source), maxSide));
  queue = result.catch(() => {});
  return result;
}

export async function thumbnailOf(source: string | Blob): Promise<string> {
  return blobToDataUrl((await scaleImage(source)).blob);
}

const urls = new Map<string, Promise<string>>();

/** URL of a display copy. Light images are shown as they are. */
export function displayUrl(source: string): Promise<string> {
  if (!isBlobRef(source) && source.length < LIGHT_SOURCE_CHARS) return Promise.resolve(source);
  // A sample identifies a data URL without keeping a very long string alive as a key.
  const middle = source.length >> 1;
  const key = isBlobRef(source) ? source : `${source.length}|${source.slice(middle, middle + 64)}`;
  const cached = urls.get(key);
  if (cached) return cached;

  const url = scaleImage(source, DISPLAY_MAX_SIDE).then(({ blob }) => URL.createObjectURL(blob));
  url.catch(() => urls.delete(key));
  urls.set(key, url);
  if (urls.size > MAX_CACHED) {
    const [oldest, stale] = urls.entries().next().value!;
    urls.delete(oldest);
    void stale.then(URL.revokeObjectURL).catch(() => {});
  }
  return url;
}
