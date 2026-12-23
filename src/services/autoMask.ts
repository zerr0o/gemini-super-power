import type { LayerMaskPayload } from '../stores/appStore';

interface Zone { x: number; y: number; w: number; h: number }

/** Width of the fade on each side, as a fraction of the zone. */
export interface FadeInsets { left: number; top: number; right: number; bottom: number }

const MASK_MAX_SIDE = 1024;

export function fadeInsets(zone: Zone, width: number, height: number, ratio: number): FadeInsets {
  const band = Math.min(zone.w, zone.h) * ratio;
  // A side on the image edge has nothing to blend with: a fade there would only bring the old image back.
  const dx = width * 0.002;
  const dy = height * 0.002;
  return {
    left: zone.x > dx ? band / zone.w : 0,
    top: zone.y > dy ? band / zone.h : 0,
    right: zone.x + zone.w < width - dx ? band / zone.w : 0,
    bottom: zone.y + zone.h < height - dy ? band / zone.h : 0,
  };
}

function rampAlong(size: number, start: number, end: number): number[] {
  const smooth = (t: number) => t >= 1 ? 1 : t * t * (3 - 2 * t);
  return Array.from({ length: size }, (_, index) => {
    const position = (index + 0.5) / size;
    return (start ? smooth(position / start) : 1) * (end ? smooth((1 - position) / end) : 1);
  });
}

// The on-canvas preview and the real mask share this function, so they always match.
function paint(canvas: HTMLCanvasElement, insets: FadeInsets, shade: (visible: number) => [gray: number, alpha: number]) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const columns = rampAlong(width, insets.left, insets.right);
  const rows = rampAlong(height, insets.top, insets.bottom);
  const image = ctx.createImageData(width, height);
  let offset = 0;
  for (const row of rows) {
    for (const column of columns) {
      const [gray, alpha] = shade(row * column);
      image.data[offset] = image.data[offset + 1] = image.data[offset + 2] = gray * 255;
      image.data[offset + 3] = alpha * 255;
      offset += 4;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/** Darkens what the fade hides, up to the dimming used outside the zone. */
export function paintFadePreview(canvas: HTMLCanvasElement, insets: FadeInsets, dimming: number) {
  paint(canvas, insets, visible => [0, (1 - visible) * dimming]);
}

export function createFadeMask(zone: Zone, width: number, height: number, ratio: number): LayerMaskPayload | null {
  const insets = fadeInsets(zone, width, height, ratio);
  if (!Object.values(insets).some(inset => inset > 0)) return null;
  // A gradient survives upscaling, so a small mask is enough for an 8K layer.
  const scale = Math.min(1, MASK_MAX_SIDE / Math.max(zone.w, zone.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(zone.w * scale));
  canvas.height = Math.max(1, Math.round(zone.h * scale));
  // Masks are read as linear light, so the gray level must be sRGB encoded to get an even fade.
  paint(canvas, insets, visible => [visible <= 0.0031308 ? visible * 12.92 : 1.055 * visible ** (1 / 2.4) - 0.055, 1]);
  return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height, updatedAt: Date.now() };
}
