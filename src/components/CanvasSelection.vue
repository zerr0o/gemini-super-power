<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { Check, ChevronsLeftRight, Plus, Star, X as XIcon } from 'lucide-vue-next';

import { ASPECT_RATIO_VALUES, findClosestRatio } from '../services/geminiService';
import type { AspectRatio } from '../services/geminiService';
import { fadeInsets, paintFadePreview } from '../services/autoMask';
import type { LayerMaskPayload } from '../stores/appStore';
import BitmapCanvas from './BitmapCanvas.vue';
import { putBlob } from '../services/blobStore';
import { canvasToBlob, createAlphaMaskCanvas, createMaskCanvas, loadCachedImage, renderLayerComposite, updateAlphaMaskRegion } from '../services/layerRendering';

const props = withDefaults(defineProps<{
  imageSrc: string;
  detail: ImageBitmap | null;
  /** Earlier version shown on the left of a sliding edge. */
  compareSrc?: string | null;
  compareDetail?: ImageBitmap | null;
  isTransparent?: boolean;
  originalSource: () => Promise<CanvasImageSource>;
  targetRatio: 'auto' | AspectRatio;
  availableRatios: readonly AspectRatio[];
  previewSrc?: string | null;
  overlaySrc?: string | null;
  overlayOpacity?: number;
  hasExplicitPrimaryReference?: boolean;
  canAddSecondaryReference?: boolean;
  liveLayers?: MaskEditableLayer[] | null;
  liveDocumentWidth?: number | null;
  liveDocumentHeight?: number | null;
  maskEditEnabled?: boolean;
  maskTargetNodeId?: string | null;
  maskBrushRadius?: number;
  maskBrushHardness?: number;
  maskBrushMode?: 'hide' | 'reveal';
  maskViewEnabled?: boolean;
  maskBorderVisible?: boolean;
  /** Share of the zone faded on each side. 0 turns the automatic mask off. */
  fadeRatio?: number;
}>(), {
  compareSrc: null,
  compareDetail: null,
  isTransparent: false,
  previewSrc: null,
  overlaySrc: null,
  overlayOpacity: 0.5,
  hasExplicitPrimaryReference: false,
  canAddSecondaryReference: true,
  liveLayers: null,
  liveDocumentWidth: null,
  liveDocumentHeight: null,
  maskEditEnabled: false,
  maskTargetNodeId: null,
  maskBrushRadius: 56,
  maskBrushHardness: 0.72,
  maskBrushMode: 'hide',
  maskViewEnabled: false,
  maskBorderVisible: false,
  fadeRatio: 0,
});

export interface CropData {
  /** Ref of the cropped picture. */
  source: string;
  originalWidth: number;
  originalHeight: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CropConfirmAction = 'replace-primary' | 'add-secondary';

export interface CanvasViewState {
  zoom: number;
  zoomPercent: number;
  canPan: boolean;
}

export interface MaskEditableLayer {
  nodeId: string;
  left: number;
  top: number;
  width: number;
  height: number;
  sourceDataUrl: string;
  layerMask?: LayerMaskPayload | null;
}

export interface MaskEditorState {
  canUndo: boolean;
  canRedo: boolean;
  hasMask: boolean;
  isDirty: boolean;
  targetNodeId: string | null;
}

const emit = defineEmits<{
  (e: 'cropped', data: CropData, action: CropConfirmAction): void;
  (e: 'update:ratio', ratio: AspectRatio): void;
  (e: 'update:selectionPx', w: number, h: number): void;
  (e: 'update:view', state: CanvasViewState): void;
  (e: 'mask-updated', payload: { nodeId: string; mask: LayerMaskPayload | null }): void;
  (e: 'mask-state-change', state: MaskEditorState): void;
  (e: 'update:brushRadius', radius: number): void;
  (e: 'update:brushHardness', hardness: number): void;
}>();

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.1;

const containerRef = ref<HTMLDivElement | null>(null);
const imageRef = ref<HTMLImageElement | null>(null);
const liveCompositeCanvasRef = ref<HTMLCanvasElement | null>(null);

const mode = ref<'idle' | 'draw' | 'drag' | 'resize-nw' | 'resize-ne' | 'resize-se' | 'resize-sw' | 'pan'>('idle');
const startPos = ref({ x: 0, y: 0 });
const currentPos = ref({ x: 0, y: 0 });
const boxMetrics = ref({ x: 0, y: 0, w: 0, h: 0 });
const initialBox = ref({ x: 0, y: 0, w: 0, h: 0 });
const initialPan = ref({ x: 0, y: 0 });
const zoom = ref(1);
const panOffset = ref({ x: 0, y: 0 });
const naturalSize = ref({ width: 0, height: 0 });
const containerSize = ref({ width: 0, height: 0 });
const isMaskPainting = ref(false);
const isBrushResizing = ref(false);
const brushResizeStart = ref({ x: 0, y: 0 });
const brushResizeInitial = ref({ radius: 56, hardness: 0.72 });
const brushResizePreview = ref<{ x: number; y: number } | null>(null);
const maskCanvas = ref<HTMLCanvasElement | null>(null);
const alphaMaskCanvas = ref<HTMLCanvasElement | null>(null);
const hasDirtyMask = ref(false);
const maskPointerPreview = ref<{ x: number; y: number; inside: boolean } | null>(null);
const selectedLayerImage = ref<HTMLImageElement | null>(null);
const staticUnderlayCanvas = ref<HTMLCanvasElement | null>(null);
const staticOverlayCanvas = ref<HTMLCanvasElement | null>(null);
const selectedLayerRenderCanvas = ref<HTMLCanvasElement | null>(null);
const currentMaskNodeId = ref<string | null>(null);
const currentMaskDataUrl = ref<string | null>(null);

let resizeObserver: ResizeObserver | null = null;
let liveCompositeFrame: number | null = null;
let liveCompositeRenderToken = 0;
let liveCompositeCacheToken = 0;
let lastMaskPoint: { x: number; y: number } | null = null;
let isAlphaMaskDirty = true;
let alphaMaskDirtyRect: { x: number; y: number; w: number; h: number } | null = null;
let maskPersistToken = 0;
const TILE_SIZE = 128;
type StrokeTiles = Map<number, ImageData>;
type MaskSnapshot = StrokeTiles | HTMLCanvasElement;
const maskUndoStack: MaskSnapshot[] = [];
const maskRedoStack: MaskSnapshot[] = [];

function expandDirtyRect(cx: number, cy: number, radius: number) {
  const rect = {
    x: cx - radius,
    y: cy - radius,
    w: radius * 2,
    h: radius * 2,
  };
  if (!alphaMaskDirtyRect) {
    alphaMaskDirtyRect = rect;
  } else {
    const left = Math.min(alphaMaskDirtyRect.x, rect.x);
    const top = Math.min(alphaMaskDirtyRect.y, rect.y);
    const right = Math.max(alphaMaskDirtyRect.x + alphaMaskDirtyRect.w, rect.x + rect.w);
    const bottom = Math.max(alphaMaskDirtyRect.y + alphaMaskDirtyRect.h, rect.y + rect.h);
    alphaMaskDirtyRect = { x: left, y: top, w: right - left, h: bottom - top };
  }
}

function parseRatio(r: string) {
  if (r === 'auto') return 0;
  return ASPECT_RATIO_VALUES[r as AspectRatio] || 1;
}

function getImageRenderBox(
  naturalWidth: number,
  naturalHeight: number,
  containerWidth: number,
  containerHeight: number,
) {
  const imgRatio = naturalWidth / naturalHeight;
  const contRatio = containerWidth / containerHeight;

  let w = containerWidth;
  let h = containerHeight;
  let x = 0;
  let y = 0;

  if (imgRatio > contRatio) {
    h = w / imgRatio;
    y = (containerHeight - h) / 2;
  } else {
    w = h * imgRatio;
    x = (containerWidth - w) / 2;
  }
  return { x, y, w, h };
}

function clamp(val: number, min: number, max: number) {
  return Math.max(min, Math.min(max, val));
}

const renderBox = computed(() => {
  if (naturalSize.value.width < 1 || naturalSize.value.height < 1 || containerSize.value.width < 1 || containerSize.value.height < 1) {
    return null;
  }

  return getImageRenderBox(
    naturalSize.value.width,
    naturalSize.value.height,
    containerSize.value.width,
    containerSize.value.height,
  );
});

const zoomPercent = computed(() => Math.round(zoom.value * 100));
const canPan = computed(() => zoom.value > 1.001);
const selectedMaskLayer = computed(() =>
  props.liveLayers?.find(layer => layer.nodeId === props.maskTargetNodeId) || null
);
const selectedMaskLayerIndex = computed(() =>
  props.liveLayers?.findIndex(layer => layer.nodeId === props.maskTargetNodeId) ?? -1
);
const shouldRenderLiveComposite = computed(() =>
  !!props.liveLayers?.length
  && !!props.liveDocumentWidth
  && !!props.liveDocumentHeight
  && !!selectedMaskLayer.value
  && props.maskEditEnabled
);

const stageStyle = computed(() => {
  const box = renderBox.value;
  if (!box) return { display: 'none' };

  return {
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.w}px`,
    height: `${box.h}px`,
    transform: `translate(${panOffset.value.x}px, ${panOffset.value.y}px) scale(${zoom.value})`,
    transformOrigin: 'top left',
  };
});

// The validate/cancel toolbar lives in container space (outside the zoomed
// stage) and is clamped so it stays reachable even when the selection fills
// or extends past the viewport (e.g. double-click select-all).
const CROP_TOOLBAR_WIDTH = 128;
const CROP_TOOLBAR_HEIGHT = 40;
const CROP_TOOLBAR_MARGIN = 8;

const cropToolbarStyle = computed(() => {
  const stage = renderBox.value;
  if (!stage || boxMetrics.value.w <= 0) return { display: 'none' };

  const viewWidth = containerSize.value.width;
  const viewHeight = containerSize.value.height;
  if (viewWidth < 1 || viewHeight < 1) return { display: 'none' };

  const toViewX = (x: number) => stage.x + panOffset.value.x + x * zoom.value;
  const toViewY = (y: number) => stage.y + panOffset.value.y + y * zoom.value;

  const boxLeft = toViewX(boxMetrics.value.x);
  const boxRight = toViewX(boxMetrics.value.x + boxMetrics.value.w);
  const boxTop = toViewY(boxMetrics.value.y);
  const boxBottom = toViewY(boxMetrics.value.y + boxMetrics.value.h);
  const centerX = (boxLeft + boxRight) / 2;

  // Prefer just below the selection, fall back to above it, then clamp.
  let top = boxBottom + 12;
  if (top + CROP_TOOLBAR_HEIGHT > viewHeight - CROP_TOOLBAR_MARGIN) {
    const aboveTop = boxTop - CROP_TOOLBAR_HEIGHT - 12;
    if (aboveTop >= CROP_TOOLBAR_MARGIN) {
      top = aboveTop;
    }
  }
  top = Math.min(
    Math.max(top, CROP_TOOLBAR_MARGIN),
    Math.max(CROP_TOOLBAR_MARGIN, viewHeight - CROP_TOOLBAR_HEIGHT - CROP_TOOLBAR_MARGIN)
  );

  const left = Math.max(
    CROP_TOOLBAR_MARGIN,
    Math.min(centerX - CROP_TOOLBAR_WIDTH / 2, viewWidth - CROP_TOOLBAR_WIDTH - CROP_TOOLBAR_MARGIN)
  );

  return { left: `${left}px`, top: `${top}px` };
});

function emitViewState() {
  emit('update:view', {
    zoom: zoom.value,
    zoomPercent: zoomPercent.value,
    canPan: canPan.value,
  });
}

function pushMaskUndoSnapshot(snapshot: MaskSnapshot = new Map()) {
  maskUndoStack.push(snapshot);
  if (maskUndoStack.length > 24) maskUndoStack.shift();
  maskRedoStack.length = 0;
}

// Capture each touched tile once, before the first stamp that overlaps it.
function saveBrushTiles(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const tiles = maskUndoStack[maskUndoStack.length - 1];
  if (!(tiles instanceof Map)) return;
  const { width, height } = ctx.canvas;
  const r = props.maskBrushRadius + 1;
  const left = Math.max(0, Math.floor((x - r) / TILE_SIZE) * TILE_SIZE);
  const top = Math.max(0, Math.floor((y - r) / TILE_SIZE) * TILE_SIZE);
  for (let ty = top; ty < Math.min(y + r, height); ty += TILE_SIZE) {
    for (let tx = left; tx < Math.min(x + r, width); tx += TILE_SIZE) {
      const key = ty * width + tx;
      if (!tiles.has(key)) {
        tiles.set(key, ctx.getImageData(tx, ty, Math.min(TILE_SIZE, width - tx), Math.min(TILE_SIZE, height - ty)));
      }
    }
  }
}

function emitMaskState() {
  emit('mask-state-change', {
    canUndo: maskUndoStack.length > 0,
    canRedo: maskRedoStack.length > 0,
    hasMask: !!currentMaskDataUrl.value || hasDirtyMask.value,
    isDirty: hasDirtyMask.value,
    targetNodeId: selectedMaskLayer.value?.nodeId || null,
  });
}

function serializeMaskCanvas(canvas: HTMLCanvasElement): Promise<LayerMaskPayload | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) { resolve(null); return; }
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve({
          dataUrl: reader.result as string,
          width: canvas.width,
          height: canvas.height,
          updatedAt: Date.now(),
        });
      };
      reader.readAsDataURL(blob);
    }, 'image/png');
  });
}

function syncAlphaMaskCanvas() {
  if (!maskCanvas.value) {
    alphaMaskCanvas.value = null;
    isAlphaMaskDirty = false;
    alphaMaskDirtyRect = null;
    return;
  }

  if (!isAlphaMaskDirty && alphaMaskCanvas.value) return;

  if (alphaMaskCanvas.value && alphaMaskDirtyRect) {
    updateAlphaMaskRegion(alphaMaskCanvas.value, maskCanvas.value, alphaMaskDirtyRect);
  } else {
    alphaMaskCanvas.value = createAlphaMaskCanvas(maskCanvas.value);
  }

  isAlphaMaskDirty = false;
  alphaMaskDirtyRect = null;
}

function clearLiveCompositeCaches() {
  staticUnderlayCanvas.value = null;
  staticOverlayCanvas.value = null;
  selectedLayerImage.value = null;
  selectedLayerRenderCanvas.value = null;
  liveCompositeCacheToken += 1;
}

function scheduleLiveCompositeRender() {
  if (liveCompositeFrame !== null) return;

  liveCompositeFrame = requestAnimationFrame(() => {
    liveCompositeFrame = null;
    void renderLiveComposite();
  });
}

function updateLayoutMetrics() {
  if (containerRef.value) {
    const rect = containerRef.value.getBoundingClientRect();
    containerSize.value = { width: rect.width, height: rect.height };
  }

  if (imageRef.value) {
    naturalSize.value = {
      width: props.liveDocumentWidth || imageRef.value.naturalWidth,
      height: props.liveDocumentHeight || imageRef.value.naturalHeight,
    };
  }

  panOffset.value = clampPan(panOffset.value);
}

async function loadMaskEditorState() {
  const layer = props.maskEditEnabled ? selectedMaskLayer.value : null;
  if (!layer) {
    maskCanvas.value = null;
    alphaMaskCanvas.value = null;
    currentMaskNodeId.value = null;
    currentMaskDataUrl.value = null;
    isAlphaMaskDirty = false;
    alphaMaskDirtyRect = null;
    maskUndoStack.length = 0;
    maskRedoStack.length = 0;
    hasDirtyMask.value = false;
    clearLiveCompositeCaches();
    emitMaskState();
    scheduleLiveCompositeRender();
    return;
  }

  const nextMaskDataUrl = layer.layerMask?.dataUrl ?? null;
  if (
    maskCanvas.value
    && currentMaskNodeId.value === layer.nodeId
    && currentMaskDataUrl.value === nextMaskDataUrl
  ) {
    emitMaskState();
    scheduleLiveCompositeRender();
    return;
  }

  const mask = await createMaskCanvas(layer.layerMask ?? null, layer.width, layer.height);
  if (!props.maskEditEnabled || layer !== selectedMaskLayer.value) return;
  maskCanvas.value = mask;
  isAlphaMaskDirty = true;
  alphaMaskDirtyRect = null;
  currentMaskNodeId.value = layer.nodeId;
  currentMaskDataUrl.value = nextMaskDataUrl;
  maskUndoStack.length = 0;
  maskRedoStack.length = 0;
  hasDirtyMask.value = false;
  clearLiveCompositeCaches();
  emitMaskState();
  scheduleLiveCompositeRender();
}

async function rebuildLiveCompositeCaches() {
  const layer = selectedMaskLayer.value;
  const layers = props.liveLayers;
  const documentWidth = props.liveDocumentWidth;
  const documentHeight = props.liveDocumentHeight;
  const selectedIndex = selectedMaskLayerIndex.value;
  const box = renderBox.value;

  if (
    !shouldRenderLiveComposite.value
    || !layer
    || !layers
    || !documentWidth
    || !documentHeight
    || !box
    || selectedIndex < 0
  ) {
    clearLiveCompositeCaches();
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  const targetWidth = Math.max(1, Math.round(box.w * dpr));
  const targetHeight = Math.max(1, Math.round(box.h * dpr));
  const cacheToken = ++liveCompositeCacheToken;

  const underlayLayers = layers.slice(0, selectedIndex);
  const overlayLayers = layers.slice(selectedIndex + 1);
  const [underlayCanvas, overlayCanvas, layerImage] = await Promise.all([
    underlayLayers.length > 0
      ? renderLayerComposite(underlayLayers, documentWidth, documentHeight, {
          targetWidth,
          targetHeight,
        })
      : Promise.resolve(null),
    overlayLayers.length > 0
      ? renderLayerComposite(overlayLayers, documentWidth, documentHeight, {
          targetWidth,
          targetHeight,
        })
      : Promise.resolve(null),
    loadCachedImage(layer.sourceDataUrl),
  ]);

  if (cacheToken !== liveCompositeCacheToken) return;

  staticUnderlayCanvas.value = underlayCanvas;
  staticOverlayCanvas.value = overlayCanvas;
  selectedLayerImage.value = layerImage;
}

function clampPan(nextPan: { x: number; y: number }, nextZoom = zoom.value) {
  const box = renderBox.value;
  if (!box || nextZoom <= 1) {
    return { x: 0, y: 0 };
  }

  const minX = box.w - box.w * nextZoom;
  const minY = box.h - box.h * nextZoom;
  return {
    x: clamp(nextPan.x, minX, 0),
    y: clamp(nextPan.y, minY, 0),
  };
}

function getDefaultZoomAnchor() {
  const box = renderBox.value;
  if (!box) return null;
  return {
    x: box.x + box.w / 2,
    y: box.y + box.h / 2,
  };
}

function setZoom(nextZoom: number, anchor = getDefaultZoomAnchor()) {
  const box = renderBox.value;
  if (!box) return;

  const clampedZoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
  if (Math.abs(clampedZoom - zoom.value) < 0.001) return;

  const resolvedAnchor = anchor || getDefaultZoomAnchor();
  if (!resolvedAnchor) return;

  const anchorInViewport = {
    x: resolvedAnchor.x - box.x,
    y: resolvedAnchor.y - box.y,
  };

  const contentX = (anchorInViewport.x - panOffset.value.x) / zoom.value;
  const contentY = (anchorInViewport.y - panOffset.value.y) / zoom.value;

  zoom.value = clampedZoom;
  panOffset.value = clampPan({
    x: anchorInViewport.x - contentX * clampedZoom,
    y: anchorInViewport.y - contentY * clampedZoom,
  }, clampedZoom);

  emitViewState();
}

function zoomIn() {
  setZoom(Number((zoom.value + ZOOM_STEP).toFixed(2)));
}

function zoomOut() {
  setZoom(Number((zoom.value - ZOOM_STEP).toFixed(2)));
}

function resetView() {
  zoom.value = 1;
  panOffset.value = { x: 0, y: 0 };
  emitViewState();
}

function drawMaskCursor(ctx: CanvasRenderingContext2D) {
  const pointer = maskPointerPreview.value;
  if (!renderBox.value || !selectedMaskLayer.value) return;

  const dpr = window.devicePixelRatio || 1;
  const docScale = (renderBox.value.w * dpr) / Math.max(1, naturalSize.value.width);

  if (isBrushResizing.value && brushResizePreview.value) {
    const px = brushResizePreview.value.x * dpr;
    const py = brushResizePreview.value.y * dpr;
    const outerR = props.maskBrushRadius * docScale;
    const innerR = outerR * Math.min(0.99, Math.max(0, props.maskBrushHardness));

    ctx.save();
    ctx.beginPath();
    ctx.arc(px, py, outerR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 80, 80, 0.18)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, innerR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 80, 80, 0.28)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, outerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 110, 110, 0.9)';
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (!pointer?.inside) return;

  const cursorRadius = props.maskBrushRadius * docScale;
  ctx.save();
  ctx.beginPath();
  ctx.arc(pointer.x * dpr, pointer.y * dpr, cursorRadius, 0, Math.PI * 2);
  ctx.strokeStyle = props.maskBrushMode === 'hide'
    ? 'rgba(255, 110, 110, 0.95)'
    : 'rgba(255, 255, 255, 0.92)';
  ctx.lineWidth = 1.5 * dpr;
  ctx.setLineDash([6 * dpr, 4 * dpr]);
  ctx.stroke();
  ctx.restore();
}

async function renderLiveComposite() {
  const canvas = liveCompositeCanvasRef.value;
  const box = renderBox.value;
  const layer = selectedMaskLayer.value;
  if (!canvas || !box) return;

  const dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.max(1, Math.round(box.w * dpr));
  const pixelHeight = Math.max(1, Math.round(box.h * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!shouldRenderLiveComposite.value || !layer || !props.liveLayers || !props.liveDocumentWidth || !props.liveDocumentHeight) {
    return;
  }

  const renderToken = ++liveCompositeRenderToken;

  if (!selectedLayerImage.value) {
    await rebuildLiveCompositeCaches();
    if (renderToken !== liveCompositeRenderToken) return;
  }

  syncAlphaMaskCanvas();

  const drawScaleX = canvas.width / props.liveDocumentWidth;
  const drawScaleY = canvas.height / props.liveDocumentHeight;
  const drawLeft = Math.round(layer.left * drawScaleX);
  const drawTop = Math.round(layer.top * drawScaleY);
  const drawWidth = Math.max(1, Math.round(layer.width * drawScaleX));
  const drawHeight = Math.max(1, Math.round(layer.height * drawScaleY));

  if (staticUnderlayCanvas.value) {
    ctx.drawImage(staticUnderlayCanvas.value, 0, 0, canvas.width, canvas.height);
  }

  if (selectedLayerImage.value && alphaMaskCanvas.value) {
    if (
      !selectedLayerRenderCanvas.value
      || selectedLayerRenderCanvas.value.width !== drawWidth
      || selectedLayerRenderCanvas.value.height !== drawHeight
    ) {
      selectedLayerRenderCanvas.value = document.createElement('canvas');
      selectedLayerRenderCanvas.value.width = drawWidth;
      selectedLayerRenderCanvas.value.height = drawHeight;
    }

    const selectedCtx = selectedLayerRenderCanvas.value.getContext('2d');
    if (selectedCtx) {
      selectedCtx.clearRect(0, 0, drawWidth, drawHeight);
      selectedCtx.drawImage(selectedLayerImage.value, 0, 0, drawWidth, drawHeight);
      selectedCtx.globalCompositeOperation = 'destination-in';
      selectedCtx.drawImage(alphaMaskCanvas.value, 0, 0, drawWidth, drawHeight);
      selectedCtx.globalCompositeOperation = 'source-over';
    }
  }

  if (props.maskViewEnabled && maskCanvas.value) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.94)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (staticUnderlayCanvas.value || staticOverlayCanvas.value || selectedLayerRenderCanvas.value) {
      ctx.save();
      ctx.globalAlpha = 0.18;
      if (staticUnderlayCanvas.value) {
        ctx.drawImage(staticUnderlayCanvas.value, 0, 0, canvas.width, canvas.height);
      }
      if (selectedLayerRenderCanvas.value) {
        ctx.drawImage(selectedLayerRenderCanvas.value, drawLeft, drawTop, drawWidth, drawHeight);
      }
      if (staticOverlayCanvas.value) {
        ctx.drawImage(staticOverlayCanvas.value, 0, 0, canvas.width, canvas.height);
      }
      ctx.restore();
    }

    ctx.drawImage(
      maskCanvas.value,
      drawLeft,
      drawTop,
      drawWidth,
      drawHeight,
    );
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.72)';
    ctx.lineWidth = 1;
    ctx.strokeRect(
      drawLeft + 0.5,
      drawTop + 0.5,
      drawWidth - 1,
      drawHeight - 1,
    );
  } else {
    if (selectedLayerRenderCanvas.value) {
      ctx.drawImage(selectedLayerRenderCanvas.value, drawLeft, drawTop, drawWidth, drawHeight);
    }
    if (staticOverlayCanvas.value) {
      ctx.drawImage(staticOverlayCanvas.value, 0, 0, canvas.width, canvas.height);
    }
    if (props.maskBorderVisible) {
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        drawLeft + 0.5,
        drawTop + 0.5,
        drawWidth - 1,
        drawHeight - 1,
      );
    }
  }

  drawMaskCursor(ctx);
}

function getLocalPoint(clientX: number, clientY: number, unclamped = false) {
  const box = renderBox.value;
  const containerRect = containerRef.value?.getBoundingClientRect();
  if (!box || !containerRect) return null;

  const xInContainer = clientX - containerRect.left;
  const yInContainer = clientY - containerRect.top;
  const rawX = (xInContainer - box.x - panOffset.value.x) / zoom.value;
  const rawY = (yInContainer - box.y - panOffset.value.y) / zoom.value;

  return {
    x: unclamped ? rawX : clamp(rawX, 0, box.w),
    y: unclamped ? rawY : clamp(rawY, 0, box.h),
    xInContainer,
    yInContainer,
  };
}

function getDocumentPoint(clientX: number, clientY: number, unclamped = false) {
  const localPoint = getLocalPoint(clientX, clientY, unclamped);
  const box = renderBox.value;
  if (!localPoint || !box || naturalSize.value.width < 1 || naturalSize.value.height < 1) return null;

  return {
    localX: localPoint.x,
    localY: localPoint.y,
    docX: (localPoint.x / box.w) * naturalSize.value.width,
    docY: (localPoint.y / box.h) * naturalSize.value.height,
  };
}

function getMaskPoint(clientX: number, clientY: number) {
  const layer = selectedMaskLayer.value;
  const editableMask = maskCanvas.value;
  const point = getDocumentPoint(clientX, clientY, true);
  if (!layer || !editableMask || !point) {
    maskPointerPreview.value = null;
    return null;
  }

  maskPointerPreview.value = {
    x: point.localX,
    y: point.localY,
    inside: true,
  };

  return {
    x: ((point.docX - layer.left) / Math.max(1, layer.width)) * editableMask.width,
    y: ((point.docY - layer.top) / Math.max(1, layer.height)) * editableMask.height,
  };
}

function emitSelectionPx() {
  const box = renderBox.value;
  if (!imageRef.value || !box || boxMetrics.value.w < 1 || boxMetrics.value.h < 1) {
    emit('update:selectionPx', 0, 0);
    return;
  }

  const scaleX = naturalSize.value.width / box.w;
  const scaleY = naturalSize.value.height / box.h;
  emit('update:selectionPx', Math.round(boxMetrics.value.w * scaleX), Math.round(boxMetrics.value.h * scaleY));
}

function stampMaskBrush(x: number, y: number) {
  const editableMask = maskCanvas.value;
  if (!editableMask) return;

  const ctx = editableMask.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  saveBrushTiles(ctx, x, y);
  const hardness = Math.min(0.99, Math.max(0, props.maskBrushHardness));
  const innerRadius = props.maskBrushRadius * hardness;
  const gradient = ctx.createRadialGradient(x, y, innerRadius, x, y, props.maskBrushRadius);

  if (props.maskBrushMode === 'hide') {
    gradient.addColorStop(0, 'rgb(0, 0, 0)');
    gradient.addColorStop(1, 'rgb(255, 255, 255)');
  } else {
    gradient.addColorStop(0, 'rgb(255, 255, 255)');
    gradient.addColorStop(1, 'rgb(0, 0, 0)');
  }

  ctx.save();
  ctx.globalCompositeOperation = props.maskBrushMode === 'hide' ? 'darken' : 'lighten';
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, props.maskBrushRadius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  isAlphaMaskDirty = true;
  expandDirtyRect(x, y, props.maskBrushRadius);
}

function paintMaskBetweenPoints(from: { x: number; y: number }, to: { x: number; y: number }) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const spacing = Math.max(1, props.maskBrushRadius * 0.35);
  const steps = Math.max(1, Math.ceil(distance / spacing));

  for (let step = 0; step <= steps; step += 1) {
    const t = steps === 0 ? 0 : step / steps;
    stampMaskBrush(
      from.x + ((to.x - from.x) * t),
      from.y + ((to.y - from.y) * t),
    );
  }
}

async function persistMask() {
  const layer = selectedMaskLayer.value;
  const editableMask = maskCanvas.value;
  if (!layer || !editableMask || !hasDirtyMask.value) return;

  const token = ++maskPersistToken;
  const serializedMask = await serializeMaskCanvas(editableMask);
  if (token !== maskPersistToken) return;

  currentMaskNodeId.value = layer.nodeId;
  currentMaskDataUrl.value = serializedMask?.dataUrl ?? null;
  emit('mask-updated', {
    nodeId: layer.nodeId,
    mask: serializedMask,
  });
  hasDirtyMask.value = false;
  emitMaskState();
}

function startMaskPainting(e: MouseEvent) {
  const layerPoint = getMaskPoint(e.clientX, e.clientY);
  if (!layerPoint || !maskCanvas.value) {
    scheduleLiveCompositeRender();
    return;
  }

  pushMaskUndoSnapshot();
  isMaskPainting.value = true;
  lastMaskPoint = layerPoint;
  stampMaskBrush(layerPoint.x, layerPoint.y);
  hasDirtyMask.value = true;
  emitMaskState();
  scheduleLiveCompositeRender();
}

function startPan(e: MouseEvent) {
  if (!canPan.value) return;
  mode.value = 'pan';
  startPos.value = { x: e.clientX, y: e.clientY };
  initialPan.value = { ...panOffset.value };
}

function handleMouseDown(e: MouseEvent) {
  if (!renderBox.value) return;

  if (e.button === 2 && props.maskEditEnabled && selectedMaskLayer.value) {
    e.preventDefault();
    const point = getLocalPoint(e.clientX, e.clientY);
    if (!point) return;
    isBrushResizing.value = true;
    brushResizeStart.value = { x: e.clientX, y: e.clientY };
    brushResizeInitial.value = { radius: props.maskBrushRadius, hardness: props.maskBrushHardness };
    brushResizePreview.value = { x: point.x, y: point.y };
    scheduleLiveCompositeRender();
    return;
  }

  if (e.ctrlKey && canPan.value) {
    startPan(e);
    return;
  }

  if (props.maskEditEnabled && selectedMaskLayer.value) {
    startMaskPainting(e);
    return;
  }

  const point = getLocalPoint(e.clientX, e.clientY);
  if (!point) return;

  mode.value = 'draw';
  startPos.value = { x: point.x, y: point.y };
  currentPos.value = { x: point.x, y: point.y };
  boxMetrics.value = { x: point.x, y: point.y, w: 0, h: 0 };
}

function startDrag(e: MouseEvent) {
  if (e.ctrlKey && canPan.value) {
    startPan(e);
    return;
  }

  mode.value = 'drag';
  startPos.value = { x: e.clientX, y: e.clientY };
  initialBox.value = { ...boxMetrics.value };
}

function startResize(corner: string, e: MouseEvent) {
  if (e.ctrlKey && canPan.value) {
    startPan(e);
    return;
  }

  mode.value = `resize-${corner}` as typeof mode.value;
  startPos.value = { x: e.clientX, y: e.clientY };
  initialBox.value = { ...boxMetrics.value };
}

function handleMouseMove(e: MouseEvent) {
  if (isBrushResizing.value) {
    const dx = e.clientX - brushResizeStart.value.x;
    const dy = e.clientY - brushResizeStart.value.y;
    const newRadius = Math.max(4, Math.min(300, Math.round(brushResizeInitial.value.radius - dy * 0.5)));
    const newHardness = Math.max(0, Math.min(0.99, brushResizeInitial.value.hardness + dx * 0.003));
    emit('update:brushRadius', newRadius);
    emit('update:brushHardness', Math.round(newHardness * 100) / 100);
    scheduleLiveCompositeRender();
    return;
  }

  if (mode.value === 'pan') {
    panOffset.value = clampPan({
      x: initialPan.value.x + (e.clientX - startPos.value.x),
      y: initialPan.value.y + (e.clientY - startPos.value.y),
    });
    scheduleLiveCompositeRender();
    return;
  }

  if (props.maskEditEnabled && selectedMaskLayer.value) {
    const layerPoint = getMaskPoint(e.clientX, e.clientY);
    if (isMaskPainting.value && layerPoint) {
      if (!lastMaskPoint) {
        lastMaskPoint = layerPoint;
      }

      paintMaskBetweenPoints(lastMaskPoint, layerPoint);
      lastMaskPoint = layerPoint;
      hasDirtyMask.value = true;
      emitMaskState();
    }

    scheduleLiveCompositeRender();
    if (isMaskPainting.value || layerPoint || maskPointerPreview.value) {
      return;
    }
  }

  const box = renderBox.value;
  if (mode.value === 'idle' || !box) return;

  if (mode.value === 'draw') {
    const point = getLocalPoint(e.clientX, e.clientY);
    if (!point) return;
    currentPos.value = { x: point.x, y: point.y };
    updateDrawBox();
    return;
  }

  if (mode.value === 'drag') {
    const dx = (e.clientX - startPos.value.x) / zoom.value;
    const dy = (e.clientY - startPos.value.y) / zoom.value;

    boxMetrics.value = {
      ...boxMetrics.value,
      x: clamp(initialBox.value.x + dx, 0, box.w - initialBox.value.w),
      y: clamp(initialBox.value.y + dy, 0, box.h - initialBox.value.h),
    };
    return;
  }

  if (mode.value.startsWith('resize-')) {
    handleResize(e, box);
  }
}

function handleMouseLeave() {
  if (props.maskEditEnabled) {
    maskPointerPreview.value = null;
    scheduleLiveCompositeRender();
  }
}

async function handleMouseUp() {
  if (isBrushResizing.value) {
    isBrushResizing.value = false;
    brushResizePreview.value = null;
    scheduleLiveCompositeRender();
    return;
  }

  if (isMaskPainting.value) {
    isMaskPainting.value = false;
    lastMaskPoint = null;
    scheduleLiveCompositeRender();
    await persistMask();
    return;
  }

  if (props.maskEditEnabled) {
    mode.value = 'idle';
    scheduleLiveCompositeRender();
    return;
  }

  if (mode.value === 'idle') return;

  if (mode.value === 'draw' && boxMetrics.value.w > 20) {
    if (props.targetRatio === 'auto') {
      const closest = findClosestRatio(boxMetrics.value.w, boxMetrics.value.h, props.availableRatios);
      emit('update:ratio', closest);
      snapBoxToRatio(ASPECT_RATIO_VALUES[closest]);
    }
  } else if (mode.value.startsWith('resize-')) {
    if (props.targetRatio === 'auto') {
      const closest = findClosestRatio(boxMetrics.value.w, boxMetrics.value.h, props.availableRatios);
      emit('update:ratio', closest);
      snapBoxToRatio(ASPECT_RATIO_VALUES[closest]);
    }
  }

  mode.value = 'idle';
}

function updateDrawBox() {
  let w = Math.abs(currentPos.value.x - startPos.value.x);
  let h = Math.abs(currentPos.value.y - startPos.value.y);

  if (w < 1 || h < 1) return;

  let targetR: number;
  if (props.targetRatio === 'auto') {
    const closest = findClosestRatio(w, h, props.availableRatios);
    targetR = ASPECT_RATIO_VALUES[closest];
    emit('update:ratio', closest);
  } else {
    targetR = parseRatio(props.targetRatio);
  }

  if (w / h > targetR) {
    w = h * targetR;
  } else {
    h = w / targetR;
  }

  const x = startPos.value.x < currentPos.value.x ? startPos.value.x : startPos.value.x - w;
  const y = startPos.value.y < currentPos.value.y ? startPos.value.y : startPos.value.y - h;

  boxMetrics.value = { x, y, w, h };
  emitSelectionPx();
}

function handleResize(e: MouseEvent, renderBoxValue: { w: number; h: number }) {
  const dx = (e.clientX - startPos.value.x) / zoom.value;
  const dy = (e.clientY - startPos.value.y) / zoom.value;
  let { x, y, w, h } = initialBox.value;

  if (mode.value === 'resize-se') {
    w += dx;
    h += dy;
  } else if (mode.value === 'resize-nw') {
    w -= dx;
    h -= dy;
    x += dx;
    y += dy;
  } else if (mode.value === 'resize-ne') {
    w += dx;
    h -= dy;
    y += dy;
  } else if (mode.value === 'resize-sw') {
    w -= dx;
    h += dy;
    x += dx;
  }

  const absW = Math.max(1, Math.abs(w));
  const absH = Math.max(1, Math.abs(h));

  let r: number;
  if (props.targetRatio === 'auto') {
    const closest = findClosestRatio(absW, absH, props.availableRatios);
    r = ASPECT_RATIO_VALUES[closest];
    emit('update:ratio', closest);
  } else {
    r = parseRatio(props.targetRatio);
  }

  if (w / h > r) w = h * r;
  else h = w / r;

  if (mode.value === 'resize-nw') {
    x = initialBox.value.x + (initialBox.value.w - w);
    y = initialBox.value.y + (initialBox.value.h - h);
  } else if (mode.value === 'resize-ne') {
    y = initialBox.value.y + (initialBox.value.h - h);
  } else if (mode.value === 'resize-sw') {
    x = initialBox.value.x + (initialBox.value.w - w);
  }

  if (w < 20) w = 20;
  if (h < 20) h = 20;

  if (x < 0) {
    w -= (0 - x);
    x = 0;
  }
  if (y < 0) {
    h -= (0 - y);
    y = 0;
  }
  if (x + w > renderBoxValue.w) w = renderBoxValue.w - x;
  if (y + h > renderBoxValue.h) h = renderBoxValue.h - y;

  boxMetrics.value = { x, y, w, h };
  emitSelectionPx();
}

function snapBoxToRatio(targetR: number) {
  let { x, y, w, h } = boxMetrics.value;
  if (w / h > targetR) {
    w = h * targetR;
  } else {
    h = w / targetR;
  }
  boxMetrics.value = { x, y, w, h };
  emitSelectionPx();
}

function handleWheel(e: WheelEvent) {
  if (!renderBox.value) return;

  const containerRect = containerRef.value?.getBoundingClientRect();
  if (!containerRect) return;

  const anchor = {
    x: e.clientX - containerRect.left,
    y: e.clientY - containerRect.top,
  };

  const nextZoom = e.deltaY < 0
    ? zoom.value + ZOOM_STEP
    : zoom.value - ZOOM_STEP;

  setZoom(Number(nextZoom.toFixed(2)), anchor);
}

const split = ref(50);
const isComparing = computed(() => !!props.compareSrc && !props.maskEditEnabled);
watch(isComparing, active => { if (active) cancelCrop(); });
function startCompare(event: MouseEvent) {
  // Ctrl+drag still pans. Anything else belongs to the slider, not to a new zone.
  if (event.ctrlKey) event.preventDefault();
  else event.stopPropagation();
}

const OUTSIDE_DIMMING = 0.6;
const fadeCanvas = ref<HTMLCanvasElement | null>(null);
const selectionFade = computed(() => {
  const box = renderBox.value;
  const zone = boxMetrics.value;
  if (!props.fadeRatio || !box || zone.w < 1 || zone.h < 1) return null;
  const insets = fadeInsets(zone, box.w, box.h, props.fadeRatio);
  return Object.values(insets).some(inset => inset > 0) ? insets : null;
});
const sharpZoneStyle = computed(() => {
  const insets = selectionFade.value;
  if (!insets) return {};
  const percent = (value: number) => `${value * 100}%`;
  return { left: percent(insets.left), top: percent(insets.top), right: percent(insets.right), bottom: percent(insets.bottom) };
});
watch([fadeCanvas, selectionFade], ([canvas, insets]) => {
  if (canvas && insets) paintFadePreview(canvas, insets, OUTSIDE_DIMMING);
}, { flush: 'post' });

async function finalizeCrop(action: CropConfirmAction = 'replace-primary') {
  const box = renderBox.value;
  if (!imageRef.value || !box) return;
  if (boxMetrics.value.w < 20 || boxMetrics.value.h < 20) return;

  const natW = naturalSize.value.width;
  const natH = naturalSize.value.height;
  const scaleX = natW / box.w;
  const scaleY = natH / box.h;

  const realX = Math.round(boxMetrics.value.x * scaleX);
  const realY = Math.round(boxMetrics.value.y * scaleY);
  const realW = Math.round(boxMetrics.value.w * scaleX);
  const realH = Math.round(boxMetrics.value.h * scaleY);

  const canvas = document.createElement('canvas');
  canvas.width = realW;
  canvas.height = realH;
  const ctx = canvas.getContext('2d');

  const original = await props.originalSource();
  ctx?.drawImage(original, realX, realY, realW, realH, 0, 0, realW, realH);

  const source = await putBlob(await canvasToBlob(canvas));

  emit(
    'cropped',
    {
      source,
      originalWidth: natW,
      originalHeight: natH,
      x: realX,
      y: realY,
      w: realW,
      h: realH,
    },
    action,
  );

  cancelCrop();
}

function cancelCrop() {
  boxMetrics.value = { x: 0, y: 0, w: 0, h: 0 };
  mode.value = 'idle';
  emit('update:selectionPx', 0, 0);
}

/** Puts the last state of one history back, and hands what it replaces to the other. */
async function restoreMask(from: MaskSnapshot[], to: MaskSnapshot[]) {
  const canvas = maskCanvas.value;
  if (!canvas || !selectedMaskLayer.value || isMaskPainting.value) return;
  const snapshot = from.pop();
  if (!snapshot) return;
  if (snapshot instanceof Map) {
    const ctx = canvas.getContext('2d')!;
    const replaced: StrokeTiles = new Map();
    for (const [key, tile] of snapshot) {
      const x = key % canvas.width;
      const y = Math.floor(key / canvas.width);
      replaced.set(key, ctx.getImageData(x, y, tile.width, tile.height));
      ctx.putImageData(tile, x, y);
      expandDirtyRect(x + TILE_SIZE / 2, y + TILE_SIZE / 2, TILE_SIZE / 2);
    }
    to.push(replaced);
  } else {
    to.push(canvas);
    maskCanvas.value = snapshot;
    alphaMaskDirtyRect = null;
  }
  isAlphaMaskDirty = true;
  hasDirtyMask.value = true;
  emitMaskState();
  scheduleLiveCompositeRender();
  await persistMask();
}
const undoMaskStroke = () => restoreMask(maskUndoStack, maskRedoStack);
const redoMaskStroke = () => restoreMask(maskRedoStack, maskUndoStack);

function resetMaskStroke() {
  const layer = selectedMaskLayer.value;
  if (!layer) return;

  ++maskPersistToken;
  if (maskCanvas.value) pushMaskUndoSnapshot(maskCanvas.value);

  maskCanvas.value = document.createElement('canvas');
  maskCanvas.value.width = layer.width;
  maskCanvas.value.height = layer.height;
  const ctx = maskCanvas.value.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.fillStyle = 'rgb(255, 255, 255)';
    ctx.fillRect(0, 0, maskCanvas.value.width, maskCanvas.value.height);
  }

  isAlphaMaskDirty = true;
  alphaMaskDirtyRect = null;
  hasDirtyMask.value = false;
  currentMaskNodeId.value = layer.nodeId;
  currentMaskDataUrl.value = null;
  emit('mask-updated', {
    nodeId: layer.nodeId,
    mask: null,
  });
  emitMaskState();
  scheduleLiveCompositeRender();
}

function selectAll() {
  if (props.maskEditEnabled) return;
  const box = renderBox.value;
  if (!imageRef.value || !box) return;

  boxMetrics.value = { x: 0, y: 0, w: box.w, h: box.h };
  mode.value = 'idle';
  const closest = findClosestRatio(naturalSize.value.width, naturalSize.value.height, props.availableRatios);
  emit('update:ratio', closest);
  emit('update:selectionPx', naturalSize.value.width, naturalSize.value.height);
}

function handleImageLoad() {
  updateLayoutMetrics();
  emitViewState();
  scheduleLiveCompositeRender();
}

watch(() => props.targetRatio, (newR) => {
  if (newR !== 'auto' && boxMetrics.value.w > 0 && mode.value === 'idle') {
    snapBoxToRatio(parseRatio(newR));
  }
});

// Resolution swaps must not reset zoom, pan, or an in-progress selection.
watch(() => [props.liveDocumentWidth, props.liveDocumentHeight], updateLayoutMetrics);

watch(
  () => [
    props.maskEditEnabled,
    props.maskTargetNodeId,
    selectedMaskLayer.value?.layerMask?.updatedAt ?? 0,
    props.liveLayers?.length ?? 0,
  ],
  async () => {
    if (isMaskPainting.value) return;
    await loadMaskEditorState();
  },
  { immediate: true },
);

watch(
  () => {
    if (!props.maskEditEnabled) return [false];
    const selIdx = selectedMaskLayerIndex.value;
    return [
      props.maskTargetNodeId,
      props.maskEditEnabled,
      props.liveDocumentWidth,
      props.liveDocumentHeight,
      props.liveLayers?.filter((_, i) => i !== selIdx)
        .map(layer => `${layer.nodeId}:${layer.sourceDataUrl.length}:${layer.layerMask?.updatedAt ?? 0}`).join('|') ?? '',
      renderBox.value?.w ?? 0,
      renderBox.value?.h ?? 0,
    ];
  },
  async () => {
    if (!props.maskEditEnabled) {
      clearLiveCompositeCaches();
      return;
    }
    await rebuildLiveCompositeCaches();
    emitMaskState();
    scheduleLiveCompositeRender();
  },
  { immediate: true },
);

watch(
  () => [
    props.maskViewEnabled,
    props.maskBrushRadius,
    props.maskBrushHardness,
    props.maskBrushMode,
    props.maskBorderVisible,
  ],
  () => {
    emitMaskState();
    scheduleLiveCompositeRender();
  },
  { immediate: true },
);

watch(
  () => [zoom.value, panOffset.value.x, panOffset.value.y],
  () => {
    emitViewState();
    scheduleLiveCompositeRender();
  },
  { immediate: true },
);

onMounted(() => {
  resizeObserver = new ResizeObserver(() => {
    updateLayoutMetrics();
    scheduleLiveCompositeRender();
  });
  if (containerRef.value) {
    resizeObserver.observe(containerRef.value);
  }
  updateLayoutMetrics();
  scheduleLiveCompositeRender();
  if (imageRef.value?.complete) {
    handleImageLoad();
  }
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  if (liveCompositeFrame !== null) {
    cancelAnimationFrame(liveCompositeFrame);
  }
});

defineExpose({
  finalizeCrop,
  cancelCrop,
  selectAll,
  undoMaskStroke,
  redoMaskStroke,
  resetMaskStroke,
  imageRef,
  zoomIn,
  zoomOut,
  resetView,
  zoomPercent,
  hasActiveSelection: computed(() => boxMetrics.value.w > 20 && boxMetrics.value.h > 20),
});
</script>

<template>
  <div
    ref="containerRef"
    data-tour="canvas"
    class="relative w-full h-full overflow-hidden touch-none select-none"
    @mousedown.prevent="handleMouseDown"
    @mousemove.prevent="handleMouseMove"
    @mouseup.prevent="handleMouseUp"
    @mouseleave.prevent="handleMouseLeave(); handleMouseUp()"
    @dblclick.prevent="selectAll"
    @wheel.prevent="handleWheel"
    @contextmenu.prevent>

    <img
      ref="imageRef"
      :src="imageSrc"
      class="absolute w-px h-px opacity-0 pointer-events-none"
      draggable="false"
      @load="handleImageLoad" />

    <template v-if="renderBox">
      <div v-if="previewSrc" class="absolute inset-0 z-10 pointer-events-none overflow-hidden">
        <div class="absolute" :style="stageStyle">
          <img :src="previewSrc" class="w-full h-full object-fill shadow-2xl rounded" draggable="false" />
        </div>
      </div>

      <div class="absolute z-0 rounded" :class="{ checkerboard: isTransparent }" :style="stageStyle">
        <canvas
          v-if="shouldRenderLiveComposite"
          ref="liveCompositeCanvasRef"
          class="absolute inset-0 w-full h-full pointer-events-none shadow-2xl rounded">
        </canvas>
        <BitmapCanvas v-else-if="detail" :bitmap="detail" class="w-full h-full pointer-events-none shadow-2xl rounded" />
        <img
          v-else
          :src="imageSrc"
          class="w-full h-full object-fill pointer-events-none shadow-2xl rounded"
          draggable="false" />
        <img
          v-if="overlaySrc"
          :src="overlaySrc"
          class="absolute inset-0 w-full h-full object-fill pointer-events-none rounded"
          :style="{ opacity: overlayOpacity }"
          draggable="false" />

        <template v-if="isComparing">
          <div class="checkerboard pointer-events-none absolute inset-0 rounded" :style="{ clipPath: `inset(0 ${100 - split}% 0 0)` }">
            <BitmapCanvas v-if="compareDetail" :bitmap="compareDetail" class="size-full rounded" />
            <img v-else :src="compareSrc!" class="size-full rounded object-fill" draggable="false" />
          </div>
          <div class="pointer-events-none absolute inset-y-0 -translate-x-1/2 bg-white shadow-[0_0_6px_rgba(0,0,0,0.8)]"
            :style="{ left: `${split}%`, width: `${2 / zoom}px` }">
            <span class="absolute left-1/2 top-1/2 flex size-8 items-center justify-center rounded-full bg-white text-black shadow-lg"
              :style="{ transform: `translate(-50%, -50%) scale(${1 / zoom})` }">
              <ChevronsLeftRight :size="16" />
            </span>
          </div>
          <!-- A native slider over the image: it can be dragged from anywhere, and moved with the arrow keys. -->
          <input v-model.number="split" type="range" min="0" max="100" step="0.1" aria-label="Comparison position"
            class="compare-range absolute inset-0 m-0 size-full cursor-ew-resize opacity-0"
            @mousedown="startCompare" @mousemove="mode !== 'pan' && $event.stopPropagation()" @dblclick.stop />
        </template>

        <div
          v-if="!props.maskEditEnabled && !isComparing && boxMetrics.w > 0"
          class="absolute border-2 border-primary z-20 cursor-move"
          :style="{ left: boxMetrics.x + 'px', top: boxMetrics.y + 'px', width: boxMetrics.w + 'px', height: boxMetrics.h + 'px', boxShadow: `0 0 0 9999px rgba(0,0,0,${OUTSIDE_DIMMING})` }"
          @mousedown.stop="startDrag">
          <template v-if="selectionFade">
            <canvas ref="fadeCanvas" width="128" height="128" class="pointer-events-none absolute inset-0 size-full"></canvas>
            <div data-sharp-zone :style="sharpZoneStyle"
              class="pointer-events-none absolute border-2 border-dashed border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),inset_0_0_0_1px_rgba(0,0,0,0.35)]"></div>
          </template>

          <div class="absolute -top-1.5 -left-1.5 w-3 h-3 bg-white border border-black cursor-nwse-resize rounded-full pointer-events-auto" @mousedown.stop="startResize('nw', $event)"></div>
          <div class="absolute -top-1.5 -right-1.5 w-3 h-3 bg-white border border-black cursor-nesw-resize rounded-full pointer-events-auto" @mousedown.stop="startResize('ne', $event)"></div>
          <div class="absolute -bottom-1.5 -left-1.5 w-3 h-3 bg-white border border-black cursor-nesw-resize rounded-full pointer-events-auto" @mousedown.stop="startResize('sw', $event)"></div>
          <div class="absolute -bottom-1.5 -right-1.5 w-3 h-3 bg-white border border-black cursor-nwse-resize rounded-full pointer-events-auto" @mousedown.stop="startResize('se', $event)"></div>
        </div>
      </div>
    </template>

    <template v-if="isComparing">
      <span class="pointer-events-none absolute left-2 top-2 z-20 rounded bg-black/75 px-2 py-0.5 text-[11px]">Before</span>
      <span class="pointer-events-none absolute right-2 top-2 z-20 rounded bg-black/75 px-2 py-0.5 text-[11px]">After</span>
    </template>

    <div
      v-if="renderBox && !props.maskEditEnabled && !isComparing && boxMetrics.w > 1 && mode === 'idle'"
      class="absolute z-40 flex gap-2"
      :style="cropToolbarStyle"
      style="isolation: isolate;">
      <template v-if="hasExplicitPrimaryReference">
        <div class="relative">
          <button
            @mousedown.stop.prevent="finalizeCrop('replace-primary')"
            class="bg-primary hover:bg-primaryHover text-[#000] p-2 rounded-full shadow-[0_4px_15px_rgba(250,204,21,0.4)] transition-colors"
            title="Replace Ref 1 with this selection">
            <Check :size="18" stroke-width="3" />
          </button>
          <span class="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-yellow-300 text-[#000] flex items-center justify-center shadow pointer-events-none">
            <Star :size="10" class="fill-current" />
          </span>
        </div>
        <button
          @mousedown.stop.prevent="finalizeCrop('add-secondary')"
          class="p-2 rounded-full shadow-[0_4px_15px_rgba(59,130,246,0.25)] transition-colors"
          :class="canAddSecondaryReference
            ? 'bg-sky-400 hover:bg-sky-300 text-[#04111f]'
            : 'bg-surface text-textMuted border border-border opacity-50 cursor-not-allowed'"
          :disabled="!canAddSecondaryReference"
          :title="canAddSecondaryReference
            ? 'Keep Ref 1 and add this selection as an extra reference'
            : 'Reference limit reached. Remove one before adding another'">
          <Plus :size="18" stroke-width="3" />
        </button>
      </template>
      <button
        v-else
        @mousedown.stop.prevent="finalizeCrop('replace-primary')"
        class="bg-primary hover:bg-primaryHover text-[#000] p-2 rounded-full shadow-[0_4px_15px_rgba(250,204,21,0.4)] transition-colors"
        title="Set this selection as Ref 1">
        <Check :size="18" stroke-width="3" />
      </button>
      <button @mousedown.stop.prevent="cancelCrop" class="bg-surface hover:bg-red-500 hover:text-white text-textMuted border border-border p-2 rounded-full shadow-[0_4px_15px_rgba(0,0,0,0.5)] transition-colors" title="Cancel Selection">
        <XIcon :size="18" stroke-width="3" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.checkerboard {
  background: repeating-conic-gradient(#2b2b2b 0 25%, #1b1b1b 0 50%) 0 0 / 20px 20px;
}

/* A thumb without width makes the edge follow the pointer exactly. */
.compare-range::-webkit-slider-thumb {
  width: 0;
}
</style>
