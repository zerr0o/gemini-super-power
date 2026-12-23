# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Requirements

- Node.js 20+
- npm
- A Google AI Studio API key (entered in Settings tab or via `VITE_GEMINI_API_KEY` in `.env`)

## Build & Run Commands

```bash
npm run dev          # Start Vite dev server + Electron (development mode)
npm test             # Run tests/*.test.js in a hidden Electron window (npm test -- <filter> for some)
npm run build        # Type-check (vue-tsc) + Vite build + electron-builder (NSIS installer)
npm run build:dir    # Same but unpacked output (no installer)
npm run publish      # Test + build + publish to GitHub Releases (see Publish section)
npm run preview      # Preview production Vite build
```

There are no lint or format commands.

### Tests

`tests/run.mjs` serves `src/` with its own Vite server, and `tests/host.cjs` opens it in a hidden Electron window with an empty data folder. Each test runs inside the page, against the real store and interface. Steps of an array run one after the other, with a page restart in between. Requests to Google are blocked: use `mockGoogle()` from `tests/helpers.js`. Add a test for every bug that loses or changes user data.

## Publish

The publish script reads tokens from `.env.publish.local` first, then `.env.publish`, falling back to the terminal environment. Create `.env.publish.local` with `GH_TOKEN=<token>` (needs release upload permissions).

## Architecture

Electron desktop app for iterative Gemini AI image generation with branching history, layer masks, and multi-format export (PNG, layer package, PSD).

**Stack**: Electron 30 + Vue 3 + TypeScript + Pinia + Tailwind CSS 4 + Vite

### Process Model

- **Main process** (`electron/main.ts`): Window management, native file dialogs via IPC, auto-updater
- **Preload** (`electron/preload.ts`): Exposes `window.ipcRenderer` via contextBridge
- **Renderer** (`src/`): Vue 3 SPA with Pinia store

### IPC Channels

| Channel | Direction | Purpose |
|---------|-----------|---------|
| `desktop:download-done` | main→renderer | End of a file export. Exports are downloads (`src/services/fileSaver.ts`), so Chromium streams them to disk |
| `desktop:save-directory-files` | renderer→main | Multi-file folder export |
| `app-updater:get-state` | renderer→main | Get auto-update status |
| `app-updater:check` | renderer→main | Trigger update check |
| `app-updater:install` | renderer→main | Install downloaded update |

### State Management (`src/stores/appStore.ts`)

Central Pinia store managing:
- **Workspaces**: Top-level containers, each holding a tree of ImageNodes and reference images
- **ImageNodes**: Tree structure linked by `parentId` — represents generation history as a branching graph
- **Hydration**: Auto-loads from IndexedDB on startup; includes migration from legacy flat-array format
- **Persistence**: Debounced (500ms) IndexedDB saves with in-flight tracking

### Blob Storage (`src/services/blobStore.ts`)

Two-tier IndexedDB strategy to keep metadata compact:
- **Metadata store** (`boldbrush_workspaces`): Workspace JSON with `$blob:uuid` references for large data
- **Blob store** (`boldbrush-blobs`): Native Blob objects by UUID
- An image field holds a data URL or a `$blob:` ref. Refs are never resolved on load: read them with `readBlob()` / `readDataUrl()` when their bytes are needed, and never bind one to an `<img>` (use the thumbnail, a preview, or `ScaledImage.vue`)
- A zone generation stores only its patch: `blobBase64` is empty and the branch draws the image
- Refs dropped by a save go to a trash list, emptied at the next start. Unknown blobs are never deleted: they may be work to recover
- Never save a reactive proxy: IndexedDB refuses the whole save (this lost work in 0.9.0)

### Key Source Layout

| Path | Role |
|------|------|
| `src/views/GenerationView.vue` | Main canvas + prompt + generation UI (~2000 lines) |
| `src/components/CanvasSelection.vue` | Canvas mask painting with brush controls (~1450 lines) |
| `src/components/HistoryGraph.vue` | Node tree graph visualization |
| `src/components/BranchPanel.vue` | Branch list shown over the sidebar while `A` is held |
| `src/components/NodeInspector.vue` | Node metadata inspector |
| `src/components/ProjectPicker.vue` | Project dialog: thumbnails, open, create, rename, delete |
| `src/components/LayerMaskStudio.vue` | Branch-wide mask editing workspace |
| `src/services/geminiService.ts` | Gemini API calls, dynamic model list, reference size limits before upload |
| `src/services/projectFile.ts` | `.gsproject` export and import, format version, validation of foreign files |
| `src/services/storageCleanup.ts` | Finds duplicates and full copies kept by versions before 1.0 |
| `src/components/TitleMenu.vue` | Title bar tool with a menu (Pixel Density, Compare, Upscale) |
| `src/components/PromptLibrary.vue` | Prompt history of all projects, with favorites |
| `src/services/autoMask.ts` | Fade mask for a drawn zone, shared by the on-canvas preview |
| `src/services/scaledImages.ts` | Small display copies of originals, made in a worker (`ScaledImage.vue`) |
| `src/services/layerPreviews.ts` | Cached display previews of the branch (never an export source) |
| `src/services/layerExport.ts` | Export logic: PNG, layer package (folder + manifest), PSD |
| `src/services/layerRendering.ts` | Canvas compositing, mask application, image LRU cache (60 items) |
| `src/services/psdBinaryHelpers.ts` | PSD binary format construction |
| `src/workers/psdAssembler.worker.ts` | Off-thread PSD assembly |
| `src/workers/preview.worker.ts` | Off-thread layer preview compositing |
| `src/workers/scale.worker.ts` | Off-thread scaling for `ScaledImage.vue` |

### UI Tabs (in `src/App.vue`)

1. **Generation** — Canvas with prompt, reference images, mask editing
2. **History** — Interactive node tree for branch navigation
3. **Tools** — Node inspector (metadata, references, layers)
4. **Masks** — Dedicated LayerMaskStudio
5. **Settings** — API key input, auto-update status

### Styling

Tailwind v4 with custom dark theme tokens defined in `src/style.css`:
- Background `#0a0a0a`, surface `#171717`, primary `#facc15` (yellow), border `#333333`
- Electron drag regions via `.app-region-drag` / `.app-region-no-drag`

### TypeScript

Strict mode enabled with `noUnusedLocals` and `noUnusedParameters`. Target ES2020, bundler module resolution.

### Generation Data Flow

1. User draws selection on canvas, picks references, enters prompt
2. `generateImage()` calls Gemini API. Image options unknown to the SDK (`task`, `background`) go through `httpOptions.extraBody`, because it drops them silently
3. New ImageNode created as child of active node (tree branch)
4. The image is written to IndexedDB at once, the project metadata after a debounce
5. Export builds layer stack from node lineage, composites with masks, outputs PNG/PSD

**Retry** (`startRetry` in `GenerationView.vue`) reverses steps 1-3: it activates the parent node and restores the zone, references, prompt, model and `settings` stored on the node. Cancel puts the previous draft back.

`buildBranchLayerStack()` describes a branch without reading pixels. The document takes the size of its first image, then of the last `isUpscale` or `isTransparent` node. Zones are scaled from the document they were drawn on, and nothing is drawn below a transparent image. A layer always replaces what is below it (`src/services/composite.ts`): laying it on top would let the previous version show through its transparent pixels.

Never hand a GPU picture from a worker that stops: `transferToImageBitmap()` on an accelerated canvas goes blank once the worker is gone. `preview.worker.ts` draws on the CPU for this reason.

### Export Formats

- **Project file** (`.gsproject`): Everything needed to reopen a project, without the API key
- **Quick PNG**: Single composited image
- **Layer Package**: Folder of per-layer PNGs + `manifest.json`
- **PSD**: Multi-layer Photoshop file assembled in Web Worker

### Keyboard Shortcuts

**History navigation** (Generation view):
- `A` (hold): Preview lineage
- `Up`/`Down` (while holding `A`): Move through active branch
- `Left`/`Right` (while holding `A`): Switch between sibling variations at the same level
- `Space` (while holding `A`): Jump to previewed node

**Mask editing**:
- `X`: Toggle brush mode (Hide/Reveal)
- `Z`: Toggle Mask View / Live View
- `Ctrl+Z`: Undo last mask stroke
- `Ctrl+Y` or `Ctrl+Shift+Z`: Redo
- `Ctrl+drag`: Pan canvas when zoomed

### Pixel Density Overlay

Generation view includes a pixel-density heatmap, toggled from the title bar. Zoom, Search Grounding and Pixel Density are teleported there (`#canvas-tools` in `App.vue`) so nothing covers the image. Computed per layer from generated pixel dimensions vs layer coverage area. Opacity adjustable via slider. See `src/services/pixelDensity.ts`.

### Troubleshooting

- **`spawn EPERM` during build**: Rerun with elevated permissions outside the desktop sandbox
- **Auto updates not triggering**: Must be an installed packaged build (not dev server), published version must be semver-newer, release assets must be uploaded correctly
- **History missing after crash**: Workspace data only persists after successful IndexedDB save; nodes lost during a failed save are not recoverable
