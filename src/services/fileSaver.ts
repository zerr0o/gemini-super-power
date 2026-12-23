// Files are saved as downloads: Chromium streams them to disk, so a project of several gigabytes never sits in memory.
const waiting = new Map<string, { resolve: (path: string) => void; reject: (error: Error) => void }>();

window.ipcRenderer?.on('desktop:download-done', (_event, { url, state, path }: { url: string; state: string; path: string }) => {
  const request = waiting.get(url);
  waiting.delete(url);
  if (state === 'completed') request?.resolve(path);
  else request?.reject(new Error(state === 'cancelled' ? 'Export cancelled.' : 'The file could not be written.'));
});

/** Asks where to save, and resolves with the path once the file is complete. */
export async function saveFile(name: string, blob: Blob): Promise<string> {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  try {
    if (!window.ipcRenderer) {
      anchor.click();
      return name;
    }
    return await new Promise((resolve, reject) => {
      waiting.set(url, { resolve, reject });
      anchor.click();
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const isCancelled = (error: unknown) => error instanceof Error && error.message.toLowerCase().includes('cancelled');
