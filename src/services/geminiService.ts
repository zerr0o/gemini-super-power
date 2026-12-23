import { GoogleGenAI, ThinkingLevel as GeminiThinkingLevel, type GenerateContentConfig } from '@google/genai';
import { blobToDataUrl, readBlob } from './blobStore';
import { measureImage } from './imageDimensions';

export type AspectRatio = '1:1' | '1:4' | '1:8' | '2:3' | '3:2' | '3:4' | '4:1' | '4:3' | '4:5' | '5:4' | '8:1' | '9:16' | '16:9' | '21:9';
export type Resolution = '512' | '1K' | '2K' | '4K' | '8K';
export function isHighResolution(size: Resolution) {
  return size === '4K' || size === '8K';
}

export type ThinkingLevel = 'Minimal' | 'Medium' | 'High';
export type GenerationModel = string;

export const DEFAULT_MODELS = [
  { id: 'gemini-3.1-flash-image', label: 'Nano Banana 2 (3.1 Flash)' },
  { id: 'gemini-nano-banana-3', label: 'Nano Banana 3' },
  { id: 'gemini-nano-banana-2.1', label: 'Nano Banana 2.1' },
  { id: 'gemini-3.1-flash-lite-image', label: 'Nano Banana 2 Lite' },
  { id: 'gemini-3-pro-image', label: 'Nano Banana Pro' },
  { id: 'gemini-2.5-flash-image', label: 'Nano Banana (2.5 Flash)' },
];

export async function listImageModels(apiKey: string) {
  const ai = new GoogleGenAI({ apiKey });
  const pages = await ai.models.list({ config: { pageSize: 100, httpOptions: { timeout: 15000 } } });
  const models = new Map<string, string>();
  for await (const item of pages) {
    const id = item.name?.replace(/^models\//, '');
    // models.list reports methods, not output modalities. Restrict to native Gemini image families.
    if (!id?.startsWith('gemini-') || !item.supportedActions?.includes('generateContent')) continue;
    if (!/(?:^|-)(?:image|nano-banana)(?:-|$)/.test(id)) continue;
    models.set(id, item.displayName || id);
  }
  return Array.from(models, ([id, label]) => ({ id, label }));
}

export const ASPECT_RATIO_VALUES: Record<AspectRatio, number> = {
  '1:1': 1 / 1,
  '1:4': 1 / 4,
  '1:8': 1 / 8,
  '2:3': 2 / 3,
  '3:2': 3 / 2,
  '3:4': 3 / 4,
  '4:1': 4 / 1,
  '4:3': 4 / 3,
  '4:5': 4 / 5,
  '5:4': 5 / 4,
  '8:1': 8 / 1,
  '9:16': 9 / 16,
  '16:9': 16 / 9,
  '21:9': 21 / 9,
};

const FLASH_ASPECT_RATIOS: readonly AspectRatio[] = ['1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3', '4:5', '5:4', '8:1', '9:16', '16:9', '21:9'];
const PRO_ASPECT_RATIOS: readonly AspectRatio[] = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const FLASH_RESOLUTIONS: readonly Resolution[] = ['512', '1K', '2K', '4K'];
const PRO_RESOLUTIONS: readonly Resolution[] = ['1K', '2K', '4K'];

export function findClosestRatio(width: number, height: number, ratios: readonly AspectRatio[]): AspectRatio {
  const distance = (ratio: AspectRatio) => Math.abs(ASPECT_RATIO_VALUES[ratio] - width / height);
  return ratios.reduce((best, ratio) => distance(ratio) < distance(best) ? ratio : best, ratios[0] ?? '1:1');
}

export function getSupportedAspectRatios(model: GenerationModel): readonly AspectRatio[] {
  return /^(gemini-3\.1-flash-image|gemini-nano-banana-)/.test(model) ? FLASH_ASPECT_RATIOS : PRO_ASPECT_RATIOS;
}

export function getSupportedResolutions(model: GenerationModel): readonly Resolution[] {
  if (model.startsWith('gemini-2.')) return ['1K'];
  if (model.startsWith('gemini-nano-banana-3')) return [...PRO_RESOLUTIONS, '8K'];
  return model.startsWith('gemini-3.1-flash-image') ? FLASH_RESOLUTIONS : PRO_RESOLUTIONS;
}

export function getThinkingLevels(model: GenerationModel): ThinkingLevel[] {
  if (model.startsWith('gemini-nano-banana-')) return ['Minimal', 'Medium', 'High'];
  return model.startsWith('gemini-3.1-flash') ? ['Minimal', 'High'] : [];
}

export function supportsTransparency(model: GenerationModel) {
  return model.startsWith('gemini-nano-banana-3');
}

export function supportsSearch(model: GenerationModel) {
  return !model.startsWith('gemini-2.') && !model.includes('flash-lite-image');
}

const SDK_THINKING_LEVELS: Record<ThinkingLevel, GeminiThinkingLevel> = {
  Minimal: GeminiThinkingLevel.MINIMAL,
  Medium: GeminiThinkingLevel.MEDIUM,
  High: GeminiThinkingLevel.HIGH,
};

export interface GenerationParams {
  apiKey: string;
  prompt: string;
  model: GenerationModel;
  aspectRatio: AspectRatio;
  resolution: Resolution;
  referenceImages?: string[]; // base64 arrays
  useSearchGrounding?: boolean;
  thinkingLevel?: ThinkingLevel;
  isTransparent?: boolean;
}

// Google's image guide limits inline requests to 20 MB, and a cropped 8K photo is a PNG of about 90 MB.
const MAX_INLINE_CHARS = 17_000_000;

// Base64 characters per pixel of a detailed photo in JPEG 0.92, measured at 0.22 to 0.29.
const CHARS_PER_PIXEL = 0.25;

interface Size { width: number; height: number }

export interface ReferencePlan {
  source: Blob;
  from: Size;
  to: Size;
  maxChars: number;
  compress: boolean;
}

// Decides the size of every copy without encoding anything, so the user can be warned first.
export async function planReferences(references: (string | Blob)[], maxPixels: number): Promise<ReferencePlan[]> {
  const plans: ReferencePlan[] = [];
  let budget = MAX_INLINE_CHARS;
  const sources = await Promise.all(references.map(readBlob));
  // Lightest first, so small references leave their unused share to the heavy ones.
  const order = sources.map((_, index) => index).sort((a, b) => sources[a].size - sources[b].size);
  for (const [done, index] of order.entries()) {
    const source = sources[index];
    const maxChars = budget / (order.length - done);
    const chars = source.size * 4 / 3 + 100;
    // Formats Chromium cannot decode (HEIC) are sent unchanged.
    const from = await measureImage(source).catch(() => null) ?? { width: 0, height: 0 };
    const pixels = from.width * from.height;
    const compress = pixels > 0 && (pixels > maxPixels || chars > maxChars);
    const scale = compress ? Math.min(1, Math.sqrt(Math.min(maxPixels, maxChars / CHARS_PER_PIXEL) / pixels)) : 1;
    const to = { width: Math.max(1, Math.round(from.width * scale)), height: Math.max(1, Math.round(from.height * scale)) };
    plans[index] = { source, from, to, maxChars, compress };
    budget -= compress ? Math.min(maxChars, to.width * to.height * CHARS_PER_PIXEL) : chars;
  }
  return plans;
}

// Only the copy sent to Google changes: stored references, composites and exports keep every pixel.
export async function compressReference({ source, to, maxChars }: ReferencePlan): Promise<string> {
  const bitmap = await createImageBitmap(source);
  const draw = (width: number, height: number) => {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { canvas, ctx };
  };
  try {
    // JPEG encodes a 45 MP photo in under a second, WebP needs more than ten. Keep WebP for transparency.
    const probe = draw(256, 256).ctx.getImageData(0, 0, 256, 256).data;
    const type = probe.some((value, index) => index % 4 === 3 && value < 255) ? 'image/webp' : 'image/jpeg';
    // Lower the quality before the announced size. Only extreme noise needs the smaller scales.
    for (let scale = 1; ; scale *= 0.8) {
      const { canvas } = draw(to.width * scale, to.height * scale);
      for (const quality of [0.92, 0.8, 0.65, 0.5]) {
        const blob = await canvas.convertToBlob({ type, quality });
        if (blob.size * 4 / 3 + 100 > maxChars) continue;
        return await blobToDataUrl(blob);
      }
    }
  } finally {
    bitmap.close();
  }
}

type ImagePart = { text: string } | { inlineData: { mimeType: string; data: string } };

function toImagePart(source: string): ImagePart {
  const prefix = /^data:(image\/[\w.+-]+);base64,/i.exec(source);
  return { inlineData: { mimeType: prefix?.[1] || 'image/png', data: source.slice(prefix?.[0].length || 0) } };
}

interface ImageRequest {
  apiKey: string;
  model: GenerationModel;
  resolution: Resolution;
  parts: ImagePart[];
  config?: GenerateContentConfig;
  /** Image options the SDK does not know yet, and would silently drop. */
  imageOptions?: Record<string, string>;
}

/** Sends one billable request, never repeated on its own, and returns the image as a data URL. */
async function requestImage({ apiKey, model, resolution, parts, config, imageOptions }: ImageRequest): Promise<string> {
  if (!apiKey) throw new Error('API Key is missing. Please configure it in Settings.');
  const timeout = isHighResolution(resolution) ? 600_000 : 300_000;
  const extraBody = imageOptions && { generationConfig: { imageConfig: imageOptions } };
  const ai = new GoogleGenAI({ apiKey: apiKey.trim(), httpOptions: { apiVersion: 'v1beta', timeout, extraBody } });

  const started = performance.now();
  const response = await ai.models.generateContent({
    model,
    contents: parts,
    config: { responseModalities: ['IMAGE'], ...config },
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const advice = 'Try again later or choose a lower resolution.';
    if ((error as { status?: number })?.status === 504 || /DEADLINE_EXCEEDED|deadline expired/i.test(message)) {
      const seconds = Math.round((performance.now() - started) / 1000);
      throw new Error(`Google timed out (504) after ${seconds}s (${model}, ${resolution}). ${advice}`);
    }
    if (error instanceof Error && (error.name === 'AbortError' || /signal is aborted/i.test(message))) {
      throw new Error(`No response after ${timeout / 60000} minutes. ${advice}`);
    }
    throw error;
  });

  const image = response.candidates?.[0]?.content?.parts
    ?.find(part => !part.thought && part.inlineData?.data && part.inlineData.mimeType?.startsWith('image/'))?.inlineData;
  if (!image) throw new Error('Google returned no image.');
  return `data:${image.mimeType};base64,${image.data}`;
}

export function generateImage(params: GenerationParams): Promise<string> {
  const { model, resolution, thinkingLevel } = params;
  return requestImage({
    apiKey: params.apiKey,
    model,
    resolution,
    parts: [{ text: params.prompt }, ...(params.referenceImages ?? []).map(toImagePart)],
    config: {
      imageConfig: {
        aspectRatio: params.aspectRatio,
        imageSize: model.startsWith('gemini-2.') ? undefined : resolution,
      },
      thinkingConfig: thinkingLevel && getThinkingLevels(model).includes(thinkingLevel)
        ? { thinkingLevel: SDK_THINKING_LEVELS[thinkingLevel], includeThoughts: false }
        : undefined,
      tools: params.useSearchGrounding && supportsSearch(model) ? [{ googleSearch: {} }] : undefined,
    },
    imageOptions: params.isTransparent && supportsTransparency(model) ? { background: 'TRANSPARENT' } : undefined,
  });
}

export const UPSCALE_MODEL = 'gemini-nano-banana-3';
export const UPSCALE_MAX_PIXELS = 8192 ** 2;
export const UPSCALE_SIZES = ['2K', '4K', '8K'] as const satisfies Resolution[];

/** Why Google would refuse to enlarge an image to this size, or an empty string. */
export function upscaleRefusal({ width, height }: Size, size: typeof UPSCALE_SIZES[number]): string {
  if (width * height >= (parseInt(size) * 1024) ** 2 * 0.8) return 'Already this large';
  const patches = Math.ceil(width / 32) * Math.ceil(height / 32);
  if (size === '8K' && patches <= 2048 && Math.max(width, height) < 4096) return 'Enlarge to 2K first';
  return '';
}

/** Enlarges an image as it is. Google accepts neither a prompt nor a ratio here. */
export function upscaleImage(apiKey: string, source: string, resolution: Resolution): Promise<string> {
  return requestImage({
    apiKey,
    model: UPSCALE_MODEL,
    resolution,
    parts: [toImagePart(source)],
    config: { imageConfig: { imageSize: resolution } },
    imageOptions: { task: 'UPSCALE' },
  });
}
