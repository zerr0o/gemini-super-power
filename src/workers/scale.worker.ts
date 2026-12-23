// Decodes one image at a time, away from the interface, and returns a small copy with the original size.
self.onmessage = async ({ data }: MessageEvent<{ blob: Blob; maxSide: number }>) => {
  try {
    const image = await createImageBitmap(data.blob);
    const { width, height } = image;
    const scale = Math.min(1, data.maxSide / Math.max(width, height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    self.postMessage({ blob: await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 }), width, height });
  } catch {
    self.postMessage(null);
  }
};
