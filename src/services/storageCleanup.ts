import type { ImageNode, Workspace } from '../stores/appStore';
import { collectBlobRefs, isBlobRef, readBlob } from './blobStore';
import { buildNodeLineage } from './layerExport';

export interface CleanupPlan {
  /** Bytes used by all projects, and how many of them are useless. */
  used: number;
  spare: number;
  /** Ids of the zone images that carry a full copy of their document. */
  flattened: Set<string>;
  /** Ref of a duplicate, and the identical image that replaces it. */
  duplicates: Map<string, string>;
}

async function fingerprint(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Looks for what can go without losing a pixel. Changes nothing. */
export async function planCleanup(workspaces: Workspace[]): Promise<CleanupPlan> {
  const sizes = new Map<string, number>();
  for (const ref of collectBlobRefs(workspaces)) {
    sizes.set(ref, await readBlob(ref).then(blob => blob.size, () => 0));
  }
  // Earlier versions kept a full copy of the document for each replaced zone. It can go when the branch is whole:
  // the app already draws the same image from the first one and from the zones above it.
  const isReadable = (source?: string | null) => !!source && (!isBlobRef(source) || !!sizes.get(source));
  const flattened = new Set<string>();
  for (const { nodes } of workspaces) {
    for (const node of nodes) {
      const isZone = (entry: ImageNode) => !!entry.modificationBox && !!entry.geminiResultBase64;
      if (!isZone(node) || !node.blobBase64 || !node.finalResultThumbnailBase64) continue;
      const lineage = buildNodeLineage(nodes, node.id);
      const isWhole = !lineage[0].parentId && !isZone(lineage[0])
        && lineage.every(entry => isReadable(isZone(entry) ? entry.geminiResultBase64 : entry.blobBase64));
      if (isWhole) flattened.add(node.id);
    }
  }
  const slim = workspaces.map(({ nodes, referenceImages }) => ({
    referenceImages,
    nodes: nodes.map(node => flattened.has(node.id) ? { ...node, blobBase64: '', finalResultBase64: '' } : node),
  }));
  const kept = [...collectBlobRefs(slim)].filter(ref => sizes.get(ref));

  const duplicates = new Map<string, string>();
  const bySize = new Map<number, string[]>();
  for (const ref of kept) bySize.set(sizes.get(ref)!, [...bySize.get(sizes.get(ref)!) ?? [], ref]);
  for (const refs of bySize.values()) {
    if (refs.length < 2) continue;
    const known = new Map<string, string>();
    for (const ref of refs) {
      const content = await fingerprint(await readBlob(ref));
      const twin = known.get(content);
      if (twin) duplicates.set(ref, twin);
      else known.set(content, ref);
    }
  }

  const total = (refs: Iterable<string>) => [...refs].reduce((sum, ref) => sum + (sizes.get(ref) ?? 0), 0);
  const used = total(sizes.keys());
  return { used, spare: used - total(kept.filter(ref => !duplicates.has(ref))), flattened, duplicates };
}

export function applyCleanup(workspaces: Workspace[], { flattened, duplicates }: CleanupPlan) {
  const swap = (source: string) => isBlobRef(source) ? duplicates.get(source) ?? source : source;
  for (const { nodes, referenceImages } of workspaces) {
    for (const node of nodes) {
      if (flattened.has(node.id)) {
        node.blobBase64 = '';
        node.finalResultBase64 = undefined;
      }
      node.blobBase64 = swap(node.blobBase64);
      if (node.finalResultBase64) node.finalResultBase64 = swap(node.finalResultBase64);
      if (node.geminiResultBase64) node.geminiResultBase64 = swap(node.geminiResultBase64);
      for (const reference of node.referenceSnapshots ?? []) reference.dataUrl = swap(reference.dataUrl);
    }
    for (const reference of referenceImages) reference.dataUrl = swap(reference.dataUrl);
  }
}
