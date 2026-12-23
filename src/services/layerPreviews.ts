import { onScopeDispose, shallowReactive, shallowRef } from 'vue';
import type { BranchLayerStack } from './layerExport';
import type { PreviewJob } from '../workers/preview.worker';
import { importedBlob, type ImageNode } from '../stores/appStore';
import { canvasToDataUrl, renderLayerComposite } from './layerRendering';

// A cached frame is also the starting point for the next edit, never an export source.
export function useLayerPreviews(activeId: () => string | null) {
  const cache = shallowReactive(new Map<string, { key: string; url: string; blob: Blob; image: HTMLImageElement }>());
  const detail = shallowRef<ImageBitmap | null>(null);
  function clearDetail() {
    detail.value?.close();
    detail.value = null;
  }
  function drop(id: string) {
    const entry = cache.get(id);
    if (entry) URL.revokeObjectURL(entry.url);
    cache.delete(id);
  }
  function clear() { clearDetail(); for (const id of cache.keys()) drop(id); }
  onScopeDispose(clear);

  function render(stack: BranchLayerStack, nodes: ImageNode[], limit = 2048) {
    const { layers, documentWidth, documentHeight, activeNodeId } = stack;
    const scale = Math.min(1, limit / Math.max(documentWidth, documentHeight));
    const width = Math.max(1, Math.round(documentWidth * scale));
    const height = Math.max(1, Math.round(documentHeight * scale));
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
    const job: PreviewJob = { width, height, zoom, base, layers: layers.slice(start).map((layer, i) => ({
      id: layer.nodeId,
      left: Math.round(layer.left * scale), top: Math.round(layer.top * scale),
      width: Math.max(1, Math.round(layer.width * scale)), height: Math.max(1, Math.round(layer.height * scale)),
      image: (layer.kind !== 'patch' && importedBlob(nodes[start + i])) || layer.sourceDataUrl,
      mask: layer.layerMask?.dataUrl,
      save: layer.nodeId === activeNodeId || (!zoom && layer.index >= layers.length - 12),
    })) };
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
        else detail.value = bitmap;
      } else {
        canvas.toBlob(blob => { if (blob) void save(activeNodeId, blob); });
      }
    }
    try {
      worker = new Worker(new URL('../workers/preview.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = fallback;
      worker.onmessage = ({ data }) => {
        if (data.error) return fallback();
        if (data.done) return worker?.terminate();
        if (data.detail) detail.value = data.detail;
        else void save(data.id, data.blob);
      };
      worker.postMessage(job);
    } catch {
      void fallback();
    }
    return () => { cancelled = true; worker?.terminate(); };
  }
  return { cache, render, clear, detail, clearDetail };
}

export async function fullSizeSource(stack: BranchLayerStack) {
  if (stack.layers.length === 1 && !stack.layers[0].layerMask) return stack.rootCompositeDataUrl;
  return canvasToDataUrl(await renderLayerComposite(stack.layers, stack.documentWidth, stack.documentHeight));
}
