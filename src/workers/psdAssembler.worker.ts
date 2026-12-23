import { assemblePsd, maskReplacedPixels } from '../services/psdBinaryHelpers';
import type { PsdWorkerInput } from '../services/psdBinaryHelpers';

self.onmessage = ({ data }: MessageEvent<PsdWorkerInput>) => {
  try {
    maskReplacedPixels(data.layers);
    self.postMessage({ file: new Blob([assemblePsd(data) as Uint8Array<ArrayBuffer>], { type: 'image/vnd.adobe.photoshop' }) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'PSD assembly failed' });
  }
};
