import { replaceWith } from '../services/composite';

// Only display pixels pass through this worker. Crops and exports use the original layers.
export interface PreviewJob {
  width: number;
  height: number;
  base?: Blob;
  zoom: boolean;
  /** Output format of the frames. PNG by default, because a frame can be the base of the next one. */
  type?: string;
  layers: {
    id: string;
    left: number;
    top: number;
    width: number;
    height: number;
    image: Blob;
    mask?: Blob;
    save: boolean;
  }[];
}

// Match the SVG luminanceToAlpha filter used by the full-resolution renderer (linear RGB).
const linear = Float32Array.from({ length: 256 }, (_, i) => {
  const s = i / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
});

async function render({ width, height, base, layers, zoom, type }: PreviewJob) {
  const pending: Promise<void>[] = [];
  const canvas = new OffscreenCanvas(width, height);
  // On the CPU: a picture held by the graphics card would vanish with this worker, which stops once it is done.
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  if (base) {
    const image = await createImageBitmap(base);
    ctx.drawImage(image, 0, 0);
    image.close();
  }
  for (const layer of layers) {
    const image = await createImageBitmap(layer.image);
    if (layer.mask) {
      const surface = new OffscreenCanvas(layer.width, layer.height);
      const brush = surface.getContext('2d', { willReadFrequently: true })!;
      const mask = await createImageBitmap(layer.mask);
      brush.drawImage(mask, 0, 0, layer.width, layer.height);
      mask.close();
      // Grayscale mask: black hides, white reveals.
      const pixels = brush.getImageData(0, 0, layer.width, layer.height);
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        data[i + 3] *= 0.2126 * linear[data[i]] + 0.7152 * linear[data[i + 1]] + 0.0722 * linear[data[i + 2]];
      }
      brush.putImageData(pixels, 0, 0);
      const coverage = await createImageBitmap(surface);
      brush.globalCompositeOperation = 'source-in';
      brush.drawImage(image, 0, 0, layer.width, layer.height);
      replaceWith(ctx, surface, coverage, layer.left, layer.top, layer.width, layer.height);
      coverage.close();
      surface.width = 0;
    } else {
      replaceWith(ctx, image, null, layer.left, layer.top, layer.width, layer.height);
    }
    image.close();
    if (layer.save && !zoom) {
      // Snapshot now, then continue composing while the previous frame encodes.
      pending.push(canvas.convertToBlob(type ? { type, quality: 0.85 } : undefined).then(blob => {
        self.postMessage({ id: layer.id, blob });
      }));
      if (pending.length >= 3) await pending.shift();
    }
  }
  if (zoom) {
    const detail = canvas.transferToImageBitmap();
    self.postMessage({ detail }, { transfer: [detail] });
  }
  await Promise.all(pending);
  self.postMessage({ done: true });
}

self.onmessage = ({ data }: MessageEvent<PreviewJob>) => {
  render(data).catch(() => self.postMessage({ error: true }));
};
