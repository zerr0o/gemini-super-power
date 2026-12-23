import type { LayerMaskPayload } from '../stores/appStore';
import { blobToDataUrl, isBlobRef, readBlob } from './blobStore';
import { replaceWith } from './composite';

export interface RenderableLayer {
  left: number;
  top: number;
  width: number;
  height: number;
  sourceDataUrl: string;
  layerMask?: LayerMaskPayload | null;
}

const IMAGE_CACHE_MAX = 8;
const imageCache = new Map<string, Promise<HTMLImageElement>>();

async function openImage(source: string): Promise<HTMLImageElement> {
  const url = isBlobRef(source) ? URL.createObjectURL(await readBlob(source)) : source;
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Unable to decode image payload for layer rendering.'));
      img.src = url;
    });
  } finally {
    // The element keeps its bytes once loaded.
    if (url !== source) URL.revokeObjectURL(url);
  }
}

export function loadCachedImage(dataUrl: string): Promise<HTMLImageElement> {
  const existing = imageCache.get(dataUrl);
  if (existing) {
    imageCache.delete(dataUrl);
    imageCache.set(dataUrl, existing);
    return existing;
  }

  const promise = openImage(dataUrl);
  promise.catch(() => imageCache.delete(dataUrl));
  imageCache.set(dataUrl, promise);

  if (imageCache.size > IMAGE_CACHE_MAX) {
    const oldest = imageCache.keys().next().value;
    if (oldest !== undefined) imageCache.delete(oldest);
  }

  return promise;
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Unable to encode this image.')), 'image/png');
  });
}

export async function canvasToDataUrl(canvas: HTMLCanvasElement): Promise<string> {
  return blobToDataUrl(await canvasToBlob(canvas));
}

export async function createMaskCanvas(
  mask: LayerMaskPayload | null | undefined,
  width: number,
  height: number,
) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  if (mask?.dataUrl) {
    ctx.drawImage(await loadCachedImage(mask.dataUrl), 0, 0, canvas.width, canvas.height);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

const LUM_TO_ALPHA_ID = '__lum2a__';
let _lumFilterReady = false;

function ensureLumToAlphaFilter() {
  if (_lumFilterReady) return;
  _lumFilterReady = true;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  svg.style.pointerEvents = 'none';
  svg.innerHTML = `<filter id="${LUM_TO_ALPHA_ID}"><feColorMatrix type="luminanceToAlpha"/></filter>`;
  document.body.appendChild(svg);
}

function createAlphaMaskCanvas(maskCanvas: HTMLCanvasElement) {
  ensureLumToAlphaFilter();

  const alphaCanvas = document.createElement('canvas');
  alphaCanvas.width = Math.max(1, Math.round(maskCanvas.width));
  alphaCanvas.height = Math.max(1, Math.round(maskCanvas.height));

  const ctx = alphaCanvas.getContext('2d');
  if (!ctx) return alphaCanvas;

  ctx.filter = `url(#${LUM_TO_ALPHA_ID})`;
  ctx.drawImage(maskCanvas, 0, 0);
  ctx.filter = 'none';

  return alphaCanvas;
}

export interface MaskRegion { x: number; y: number; w: number; h: number }

export function mergeRegions(a: MaskRegion | null, b: MaskRegion): MaskRegion {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/**
 * The alpha of a mask at display size, for editing: an 8K mask is never filtered whole for a stroke.
 * With a previous result, only `region` (in mask pixels) is drawn again.
 */
export function drawDisplayAlpha(
  mask: HTMLCanvasElement,
  width: number,
  height: number,
  previous: HTMLCanvasElement | null = null,
  region: MaskRegion | null = null,
): HTMLCanvasElement {
  ensureLumToAlphaFilter();
  const isReusable = previous?.width === width && previous.height === height;
  const canvas = isReusable ? previous : document.createElement('canvas');
  if (!isReusable) {
    canvas.width = width;
    canvas.height = height;
  }
  // On the CPU like the mask: a stroke then copies its own area, not a whole texture.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;

  const scaleX = mask.width / width;
  const scaleY = mask.height / height;
  const area = isReusable && region ? region : { x: 0, y: 0, w: mask.width, h: mask.height };
  const left = Math.max(0, Math.floor(area.x / scaleX) - 1);
  const top = Math.max(0, Math.floor(area.y / scaleY) - 1);
  const w = Math.min(width, Math.ceil((area.x + area.w) / scaleX) + 1) - left;
  const h = Math.min(height, Math.ceil((area.y + area.h) / scaleY) + 1) - top;
  if (w <= 0 || h <= 0) return canvas;

  ctx.clearRect(left, top, w, h);
  ctx.filter = `url(#${LUM_TO_ALPHA_ID})`;
  ctx.drawImage(mask, left * scaleX, top * scaleY, w * scaleX, h * scaleY, left, top, w, h);
  ctx.filter = 'none';
  return canvas;
}

/** Decodes and scales a layer away from the interface. */
export async function loadDisplayBitmap(source: string, width: number, height: number): Promise<ImageBitmap> {
  return createImageBitmap(await readBlob(source), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
}

/** What a mask reveals, as the alpha of a canvas of the size of its layer. */
async function createMaskAlpha(mask: LayerMaskPayload, width: number, height: number) {
  return createAlphaMaskCanvas(await createMaskCanvas(mask, width, height));
}

/** A layer alone, cut by its mask. */
export async function createMaskedLayerCanvas(
  sourceDataUrl: string,
  width: number,
  height: number,
  mask: LayerMaskPayload | null | undefined,
) {
  const canvas = mask?.dataUrl ? await createMaskAlpha(mask, width, height) : document.createElement('canvas');
  if (!mask?.dataUrl) {
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable during mask rendering.');
  }
  if (mask?.dataUrl) ctx.globalCompositeOperation = 'source-in';
  ctx.drawImage(await loadCachedImage(sourceDataUrl), 0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  return canvas;
}

async function drawRenderableLayer(
  ctx: CanvasRenderingContext2D,
  layer: RenderableLayer,
  options: {
    documentWidth: number;
    documentHeight: number;
    targetWidth?: number;
    targetHeight?: number;
  },
) {
  const targetWidth = Math.max(1, Math.round(options.targetWidth ?? options.documentWidth));
  const targetHeight = Math.max(1, Math.round(options.targetHeight ?? options.documentHeight));
  const scaleX = targetWidth / options.documentWidth;
  const scaleY = targetHeight / options.documentHeight;

  const mask = layer.layerMask;
  replaceWith(
    ctx,
    mask ? await createMaskedLayerCanvas(layer.sourceDataUrl, layer.width, layer.height, mask) : await loadCachedImage(layer.sourceDataUrl),
    mask?.dataUrl ? await createMaskAlpha(mask, layer.width, layer.height) : null,
    Math.round(layer.left * scaleX),
    Math.round(layer.top * scaleY),
    Math.round(layer.width * scaleX),
    Math.round(layer.height * scaleY),
  );
}

export async function renderLayerComposite(
  layers: RenderableLayer[],
  documentWidth: number,
  documentHeight: number,
  options: { targetWidth?: number; targetHeight?: number } = {},
) {
  const targetWidth = Math.max(1, Math.round(options.targetWidth ?? documentWidth));
  const targetHeight = Math.max(1, Math.round(options.targetHeight ?? documentHeight));
  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas context unavailable during layer compositing.');
  }

  ctx.clearRect(0, 0, targetWidth, targetHeight);

  for (const layer of layers) {
    await drawRenderableLayer(ctx, layer, {
      documentWidth,
      documentHeight,
      targetWidth,
      targetHeight,
    });
  }

  return canvas;
}
