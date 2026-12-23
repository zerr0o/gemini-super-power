import { GoogleGenAI, ThinkingLevel as GeminiThinkingLevel } from '@google/genai';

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
  background?: boolean;
}

// Google's image guide limits inline requests to 20 MB, and a cropped 8K photo is a PNG of about 90 MB.
const MAX_INLINE_CHARS = 17_000_000;

// Base64 characters per pixel of a detailed photo in JPEG 0.92, measured at 0.22 to 0.29.
const CHARS_PER_PIXEL = 0.25;

interface Size { width: number; height: number }

export interface ReferencePlan {
  source: string;
  from: Size;
  to: Size;
  maxChars: number;
  compress: boolean;
}

async function readSize(source: string): Promise<Size> {
  const image = new Image();
  await new Promise(resolve => {
    image.onload = image.onerror = resolve;
    image.src = source;
  });
  return { width: image.naturalWidth, height: image.naturalHeight };
}

// Decides the size of every copy without encoding anything, so the user can be warned first.
export async function planReferences(sources: string[], maxPixels: number): Promise<ReferencePlan[]> {
  const plans: ReferencePlan[] = [];
  let budget = MAX_INLINE_CHARS;
  // Lightest first, so small references leave their unused share to the heavy ones.
  const order = sources.map((_, index) => index).sort((a, b) => sources[a].length - sources[b].length);
  for (const [done, index] of order.entries()) {
    const source = sources[index];
    const maxChars = budget / (order.length - done);
    const from = await readSize(source);
    const pixels = from.width * from.height;
    // Formats Chromium cannot decode (HEIC) are sent unchanged.
    const compress = pixels > 0 && (pixels > maxPixels || source.length > maxChars);
    const scale = compress ? Math.min(1, Math.sqrt(Math.min(maxPixels, maxChars / CHARS_PER_PIXEL) / pixels)) : 1;
    const to = { width: Math.max(1, Math.round(from.width * scale)), height: Math.max(1, Math.round(from.height * scale)) };
    plans[index] = { source, from, to, maxChars, compress };
    budget -= compress ? Math.min(maxChars, to.width * to.height * CHARS_PER_PIXEL) : source.length;
  }
  return plans;
}

// Only the copy sent to Google changes: stored references, composites and exports keep every pixel.
export async function compressReference({ source, to, maxChars }: ReferencePlan): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(source)).blob());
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
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      }
    }
  } finally {
    bitmap.close();
  }
}

interface Interaction {
  id?: string;
  status?: string;
  error?: { message?: string };
  errors?: { message?: string; code?: string }[];
  steps?: { type: string; content?: { type: string; mime_type?: string; data?: string }[] }[];
}

// Background execution requires server-side storage. Only use it after explicit opt-in.
async function generateInBackground(params: GenerationParams, images: { mimeType: string; data: string }[]) {
  const request = (body: string | null, id?: string): Promise<{ status: number; data: Interaction | null }> =>
    window.ipcRenderer.invoke('gemini:interaction', params.apiKey.trim(), body, id);
  // POST exactly once: a disconnected request may already have been accepted.
  const response = await request(JSON.stringify({
    model: params.model,
    background: true,
    store: true,
    input: [
      { type: 'text', text: params.prompt },
      ...images.map(({ mimeType, data }) => ({ type: 'image', mime_type: mimeType, data })),
    ],
    response_format: { type: 'image', aspect_ratio: params.aspectRatio, image_size: params.resolution },
    generation_config: { thinking_level: params.thinkingLevel?.toLowerCase() },
    tools: params.useSearchGrounding ? [{ type: 'google_search' }] : undefined,
  })).catch(() => {
    throw new Error('Could not confirm submission to Google. Check your connection and Google AI Studio before retrying.');
  });
  if (response.status < 200 || response.status >= 300 || !response.data) {
    throw new Error(`Google background request (HTTP ${response.status}): ${response.data?.error?.message || 'Invalid response.'}`);
  }
  let job: Interaction = response.data;
  const id = job.id;
  const deadline = Date.now() + 15 * 60_000;
  while (job.status === 'in_progress' || job.status === 'queued') {
    if (!id) throw new Error('Google returned no background interaction ID.');
    if (Date.now() >= deadline) throw new Error(`Stopped waiting for Google. Interaction ${id} may still be running.`);
    await new Promise(resolve => setTimeout(resolve, 4000));
    const poll = await request(null, id).catch(() => null);
    // Only retry status reads, never image generation.
    if (!poll || [502, 503, 504].includes(poll.status)) continue;
    if (poll.status !== 200 || !poll.data) throw new Error(`Unable to check Google interaction ${id} (HTTP ${poll.status}).`);
    job = poll.data;
  }
  if (job.status !== 'completed') {
    const error = job.errors?.[0] ?? job.error;
    throw new Error(`Google background generation ${job.status || 'failed'}: ${error?.message || 'No result returned.'}`);
  }
  for (const step of job.steps ?? []) {
    if (step.type !== 'model_output') continue;
    const image = step.content?.find(part => part.type === 'image' && part.data);
    if (image) return `data:${image.mime_type || 'image/png'};base64,${image.data}`;
  }
  throw new Error('Google completed the interaction without an image.');
}

export async function generateImage(params: GenerationParams): Promise<string> {
  if (!params.apiKey) {
    throw new Error("API Key is missing. Please configure it in Settings.");
  }
  const timeout = isHighResolution(params.resolution) ? 600_000 : 300_000;
  const ai = new GoogleGenAI({ apiKey: params.apiKey.trim(), httpOptions: { apiVersion: 'v1beta', timeout } });
  
  const tools = params.useSearchGrounding && supportsSearch(params.model) ? [{ googleSearch: {} }] : undefined;
  
  const images = (params.referenceImages ?? []).map(source => {
    const prefix = /^data:(image\/[\w.+-]+);base64,/i.exec(source);
    return { mimeType: prefix?.[1] || 'image/png', data: source.slice(prefix?.[0].length || 0) };
  });
  if (params.background) return generateInBackground(params, images);
  const contents = [{ text: params.prompt }, ...images.map(inlineData => ({ inlineData }))];

  const started = performance.now();
  const response = await ai.models.generateContent({
    model: params.model,
    contents,
    config: {
      responseModalities: ['IMAGE'],
      imageConfig: {
        aspectRatio: params.aspectRatio,
        imageSize: params.model.startsWith('gemini-2.') ? undefined : params.resolution,
      },
      thinkingConfig: params.thinkingLevel && getThinkingLevels(params.model).includes(params.thinkingLevel) ? {
        thinkingLevel: SDK_THINKING_LEVELS[params.thinkingLevel],
        includeThoughts: false
      } : undefined,
      tools,
    }
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const advice = params.model === 'gemini-nano-banana-3' && isHighResolution(params.resolution)
      ? 'Try Background generation under Resolution.' : 'Try again later.';
    if ((error as { status?: number })?.status === 504 || /DEADLINE_EXCEEDED|deadline expired/i.test(message)) {
      const seconds = Math.round((performance.now() - started) / 1000);
      throw new Error(`Google timed out (504) after ${seconds}s (${params.model}, ${params.resolution}). ${advice}`);
    }
    if (error instanceof Error && (error.name === 'AbortError' || /signal is aborted/i.test(message))) {
      throw new Error(`No response after ${timeout / 60000} minutes. ${advice}`);
    }
    throw error;
  });

  const part = response.candidates?.[0]?.content?.parts?.find(p => !p.thought && p.inlineData?.data && p.inlineData.mimeType?.startsWith('image/'));
  if (part?.inlineData) {
    const b64Data = part.inlineData.data;
    return `data:${part.inlineData.mimeType};base64,${b64Data}`;
  }

  throw new Error("No image generated or returned from Nano Banana");
}
