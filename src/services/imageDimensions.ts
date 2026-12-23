import type { ImageDimensions, ImageNode } from '../stores/appStore';
import { readBlob } from './blobStore';

function cloneImageSize(size: ImageDimensions | null | undefined): ImageDimensions | null {
  if (!size) return null;

  return {
    width: size.width,
    height: size.height,
  };
}

export function formatImageSize(size: ImageDimensions | null | undefined): string {
  if (!size) return 'Unknown';
  return `${size.width} x ${size.height}`;
}

/** Reads the size without decoding the pixels. */
export async function measureImage(source: string | Blob | null | undefined): Promise<ImageDimensions | null> {
  if (!source) return null;
  const url = URL.createObjectURL(await readBlob(source));
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Unable to read this image.'));
      img.src = url;
    });
    return { width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function resolveNodeGeneratedImageSize(node: ImageNode | null | undefined): Promise<ImageDimensions | null> {
  if (!node) return null;
  if (node.generatedImageSize) return cloneImageSize(node.generatedImageSize);
  if (node.geminiResultBase64) return measureImage(node.geminiResultBase64);
  return resolveNodeFinalImageSize(node);
}

export async function resolveNodeFinalImageSize(node: ImageNode | null | undefined): Promise<ImageDimensions | null> {
  if (!node) return null;
  if (node.finalImageSize) return cloneImageSize(node.finalImageSize);
  return measureImage(node.finalResultBase64 || node.blobBase64);
}
