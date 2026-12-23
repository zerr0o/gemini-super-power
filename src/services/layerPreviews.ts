import { onScopeDispose, shallowReactive, shallowRef } from 'vue';
import type { BranchLayerStack } from './layerExport';
import type { PreviewJob } from '../workers/preview.worker';
import { readBlob } from './blobStore';
import { renderLayerComposite, type RenderableLayer } from './layerRendering';

type Layers = (RenderableLayer & { nodeId: string })[];

function fit(stack: Pick<BranchLayerStack, 'documentWidth' | 'documentHeight'>, limit: number) {
  const scale = Math.min(1, limit / Math.max(stack.documentWidth, stack.documentHeight));
  return {
    scale,
    width: Math.max(1, Math.round(stack.documentWidth * scale)),
    height: Math.max(1, Math.round(stack.documentHeight * scale)),
  };
}

function toJobLayers(layers: Layers, scale: number, save: (layer: Layers[number]) => boolean): Promise<PreviewJob['layers']> {
  return Promise.all(layers.map(async layer => ({
    id: layer.nodeId,
    left: Math.round(layer.left * scale),
    top: Math.round(layer.top * scale),
    width: Math.max(1, Math.round(layer.width * scale)),
    height: Math.max(1, Math.round(layer.height * scale)),
    image: await readBlob(layer.sourceDataUrl),
    mask: layer.layerMask?.dataUrl ? await readBlob(layer.layerMask.dataUrl) : undefined,
    save: save(layer),
  })));
}

const createWorker = () => new Worker(new URL('../workers/preview.worker.ts', import.meta.url), { type: 'module' });

async function runJob<T>(job: PreviewJob, field: 'blob' | 'detail'): Promise<T> {
  const worker = createWorker();
  try {
    return await new Promise<T>((resolve, reject) => {
      worker.onerror = () => reject(new Error('Preview worker unavailable.'));
      worker.onmessage = ({ data }) => {
        if (data[field]) resolve(data[field]);
        else if (data.error) reject(new Error('Unable to draw this image.'));
      };
      worker.postMessage(job);
    });
  } finally {
    worker.terminate();
  }
}

/** One small picture of a branch, away from the interface. Used for thumbnails. */
export async function renderSmall(stack: BranchLayerStack, limit: number): Promise<Blob> {
  const { scale, width, height } = fit(stack, limit);
  const layers = await toJobLayers(stack.layers, scale, layer => layer.nodeId === stack.activeNodeId);
  return runJob<Blob>({ width, height, zoom: false, type: 'image/webp', layers }, 'blob');
}

/** Some layers of a document, drawn away from the interface. Null without layers. */
export async function renderLayers(layers: Layers, documentWidth: number, documentHeight: number, limit: number): Promise<ImageBitmap | null> {
  if (!layers.length) return null;
  const { scale, width, height } = fit({ documentWidth, documentHeight }, limit);
  return runJob<ImageBitmap>({ width, height, zoom: true, layers: await toJobLayers(layers, scale, () => false) }, 'detail');
}

const OPAQUE_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';

/** Where these layers replace what is below them, whatever their own transparency. */
export function renderCoverage(layers: Layers, documentWidth: number, documentHeight: number, limit: number) {
  return renderLayers(layers.map(layer => ({ ...layer, sourceDataUrl: OPAQUE_PIXEL })), documentWidth, documentHeight, limit);
}

// A cached frame is also the starting point for the next edit, never an export source.
export function useLayerPreviews(activeId: () => string | null) {
  const cache = shallowReactive(new Map<string, { key: string; url: string; blob: Blob; image: HTMLImageElement }>());
  const detail = shallowRef<ImageBitmap | null>(null);
  /** Same as `detail`, for the image it is compared with. */
  const compareDetail = shallowRef<ImageBitmap | null>(null);
  function clearDetail(target = detail) {
    target.value?.close();
    target.value = null;
  }
  function drop(id: string) {
    const entry = cache.get(id);
    if (entry) URL.revokeObjectURL(entry.url);
    cache.delete(id);
  }
  function clear() { clearDetail(); clearDetail(compareDetail); for (const id of cache.keys()) drop(id); }
  onScopeDispose(clear);

  function render(stack: BranchLayerStack, limit = 2048, target = detail) {
    const { layers, documentWidth, documentHeight, activeNodeId } = stack;
    const { scale, width, height } = fit(stack, limit);
    const zoom = limit > 2048;
    let key = `${width}x${height}`;
    const keys = new Map<string, string>();
    let start = 0;
    let base: Blob | undefined;
    layers.forEach((layer, i) => {
      key += `|${layer.nodeId}:${layer.layerMask?.updatedAt ?? 0}`;
      if (zoom) return;
      const id = layer.nodeId;
      keys.set(id, key);
      const hit = cache.get(id);
      if (hit && hit.key !== key) drop(id);
      if (hit?.key === key) {
        start = i + 1;
        base = hit.blob;
      }
    });
    if (start === layers.length) return;
    let cancelled = false;
    let worker: Worker | undefined;
    async function save(id: string, blob: Blob) {
      if (cancelled) return;
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.src = url;
      try {
        await image.decode();
      } catch {
        URL.revokeObjectURL(url);
        return;
      }
      if (cancelled) {
        URL.revokeObjectURL(url);
        return;
      }
      drop(id);
      cache.set(id, { key: keys.get(id)!, url, image, blob });
      if (cache.size > 14) {
        const oldest = [...cache.keys()].find(key => key !== activeId());
        if (oldest) drop(oldest);
      }
    }
    async function fallback() {
      worker?.terminate();
      if (cancelled) return;
      const canvas = await renderLayerComposite(layers, documentWidth, documentHeight, { targetWidth: width, targetHeight: height });
      if (zoom) {
        const bitmap = await createImageBitmap(canvas);
        if (cancelled) bitmap.close();
        else target.value = bitmap;
      } else {
        canvas.toBlob(blob => { if (blob) void save(activeNodeId, blob); });
      }
    }
    async function run() {
      const kept = new Set(layers.slice(zoom ? layers.length : -12).map(layer => layer.nodeId)).add(activeNodeId);
      const pending = await toJobLayers(layers.slice(start), scale, layer => kept.has(layer.nodeId));
      if (cancelled) return;
      worker = createWorker();
      worker.onerror = fallback;
      worker.onmessage = ({ data }) => {
        if (data.error) return fallback();
        if (data.done) return worker?.terminate();
        if (data.detail) target.value = data.detail;
        else void save(data.id, data.blob);
      };
      worker.postMessage({ width, height, zoom, base, layers: pending } satisfies PreviewJob);
    }
    run().catch(fallback);
    return () => { cancelled = true; worker?.terminate(); };
  }
  return { cache, render, clear, detail, compareDetail, clearDetail };
}
