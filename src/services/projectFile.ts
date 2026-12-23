import type { Workspace } from '../stores/appStore';
import { collectBlobRefs, isBlobRef, putBlob, readBlob, trashRefs } from './blobStore';

// A project file: a magic line, the length of the header, the header in JSON, then every image one after the other.
export const PROJECT_EXTENSION = 'gsproject';
const MAGIC = 'GEMINI-SUPER-POWER-PROJECT\n';
const FORMAT = 1;
const HEADER_MAX = 512 * 1024 * 1024;

interface Header {
  format: number;
  images: { ref: string; size: number; type: string }[];
  project: Workspace;
}

const IMAGE_FIELDS = new Set(['dataUrl', 'blobBase64', 'geminiResultBase64', 'finalResultBase64', 'finalResultThumbnailBase64']);

/** `project` must be in its saved form, with heavy images as refs. Reads nothing: the images are streamed on save. */
export async function packProject(project: Workspace): Promise<{ file: Blob; missing: number }> {
  const refs = [...collectBlobRefs(project)];
  const blobs = await Promise.all(refs.map(ref => readBlob(ref).catch(() => null)));
  const images = refs.flatMap((ref, index) => {
    const blob = blobs[index];
    return blob ? [{ ref, size: blob.size, type: blob.type }] : [];
  });
  const header = new TextEncoder().encode(JSON.stringify({ format: FORMAT, images, project } satisfies Header));
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0, header.byteLength, true);
  return {
    file: new Blob([MAGIC, length.buffer, header, ...blobs.filter(blob => blob !== null)], { type: 'application/octet-stream' }),
    missing: refs.length - images.length,
  };
}

/** Stores the images of a project file and returns the project, with new ids so it never mixes with an existing one. */
export async function unpackProject(file: Blob): Promise<Workspace> {
  const start = MAGIC.length + 4;
  if (await file.slice(0, MAGIC.length).text() !== MAGIC) throw new Error('This is not a Gemini Super Power project.');
  const length = new DataView(await file.slice(MAGIC.length, start).arrayBuffer()).getUint32(0, true);
  if (length > HEADER_MAX || start + length > file.size) throw new Error('This project file is incomplete.');
  const { format, images, project } = JSON.parse(await file.slice(start, start + length).text()) as Header;
  if (format > FORMAT) throw new Error('This project comes from a newer version. Update the app to open it.');
  if (!Array.isArray(images) || !Array.isArray(project?.nodes)) throw new Error('This project file is damaged.');
  let offset = start + length;
  if (offset + images.reduce((sum, image) => sum + image.size, 0) !== file.size) throw new Error('This project file is incomplete.');

  const replaced = new Map<string, string>(project.nodes.map(node => [node.id, crypto.randomUUID()]));
  const stored: string[] = [];
  try {
    for (const { ref, size, type } of images) {
      const copy = await putBlob(file.slice(offset, offset + size, /^image\//.test(type) ? type : ''));
      stored.push(copy);
      replaced.set(ref, copy);
      offset += size;
    }
  } catch (error) {
    await trashRefs(stored);
    throw error;
  }

  const copy = JSON.parse(JSON.stringify(project), (key, value) => {
    if (typeof value !== 'string') return value;
    const known = replaced.get(value);
    if (known) return known;
    // Only pictures carried by the file itself are accepted, never an address.
    if (isBlobRef(value) || IMAGE_FIELDS.has(key) && !value.startsWith('data:image/')) return '';
    return value;
  }) as Workspace;
  return { ...copy, id: crypto.randomUUID(), name: String(copy.name || 'Imported project').slice(0, 200) };
}
