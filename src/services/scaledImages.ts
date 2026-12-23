import { storedBlob } from './blobStore';

const LIGHT_SOURCE_CHARS = 300_000;
const MAX_CACHED = 80;
const urls = new Map<string, Promise<string>>();
let worker: Worker | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function render(source: string, trackKey: string): Promise<string> {
  const blob = await storedBlob(trackKey, source);
  return new Promise((resolve, reject) => {
    worker ??= new Worker(new URL('../workers/scale.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }: MessageEvent<Blob | null>) => {
      if (data) resolve(URL.createObjectURL(data));
      else reject(new Error('Unable to scale this image.'));
    };
    worker.onerror = () => {
      worker = undefined;
      reject(new Error('Image worker unavailable.'));
    };
    worker.postMessage(blob);
  });
}

// An 8K original takes about 180 MB once decoded, so originals are scaled one after the other.
export function scaledImage(source: string, trackKey: string): Promise<string> {
  if (source.length < LIGHT_SOURCE_CHARS) return Promise.resolve(source);
  // A sample identifies the content without keeping a 100 MB string alive as a key.
  const middle = source.length >> 1;
  const key = `${trackKey}|${source.length}|${source.slice(middle, middle + 64)}`;
  const cached = urls.get(key);
  if (cached) return cached;

  const url = queue.then(() => render(source, trackKey));
  queue = url.catch(() => urls.delete(key));
  urls.set(key, url);
  if (urls.size > MAX_CACHED) {
    const [oldest, stale] = urls.entries().next().value!;
    urls.delete(oldest);
    void stale.then(URL.revokeObjectURL).catch(() => {});
  }
  return url;
}
