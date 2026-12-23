// Decodes one original at a time and returns a small copy for display.
const MAX_SIDE = 720;

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    const image = await createImageBitmap(data);
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    self.postMessage(await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 }));
  } catch {
    self.postMessage(null);
  }
};
