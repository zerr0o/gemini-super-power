# Gemini Super Power

Gemini Super Power is a desktop creative workspace for iterative Gemini image generation. It combines generation history, branch navigation, reference management, layer masks, pixel-density inspection, PSD/layer export, and Electron packaging in a single app.

https://github.com/user-attachments/assets/c03f60c4-fd63-442b-acd6-5c0499243b7d

## Highlights

- Gemini image generation, with the model list loaded from the Google API and output up to 8K
- Branch-based node history with parent/child navigation
- Before/after lineage preview with `A`, `Up`, `Down`, `Left`, `Right`, and `Space`. The branch is listed in the sidebar, so nothing covers the image
- Layer-based export package and PSD export
- Live layer mask painting on the generation canvas
- Retry a generated image: go back to its parent with the same zone, references, prompt, and settings, then edit the prompt
- Auto mask, on by default: fades the edges of a drawn zone into the image, as an editable layer mask
- Dedicated Layer Mask Studio workspace
- Pixel density heatmap overlay
- Project picker with thumbnails to open, create, rename, and delete projects
- Project files: export a whole project to one `.gsproject` file, and import it on another computer
- Compare an image with the step before it or with the original, with a sliding edge
- Upscale an image to 2K, 4K, or 8K, and generate images with a transparent background, with Nano Banana 3
- Prompt history across all projects, with search and favorites
- Workspace/session persistence in IndexedDB. Images stay on disk until they are needed
- Electron desktop packaging and auto-update support through GitHub Releases

## Screenshots

### Generation View

![Generation view](readme-images/GeminiSuperPower1.jpg)

### History Graph

![History graph](readme-images/GeminiSuperPower2.png)

### Node Inspector

![Node inspector](readme-images/GeminiSuperPower3.png)

### Layer Mask Studio

![Layer mask studio](readme-images/GeminiSuperPower4.png)

## Stack

- Vue 3
- TypeScript
- Pinia
- Tailwind CSS
- Vite
- Electron
- electron-builder
- electron-updater

## Requirements

- Node.js 20+ recommended
- npm
- A Google AI Studio API key for generation

## Quick Start

1. Install dependencies:

```bash
npm install
```

2. Start the desktop app in development:

```bash
npm run dev
```

3. Open the app and paste your Gemini API key in `Application Settings`.

## Environment

The app currently uses your Gemini API key from the UI or from `.env`.

Example:

```env
VITE_GEMINI_API_KEY=AIzaSy...
```

## Main Workflows

### Generate

1. Load or create a root image.
2. Draw a selection on the canvas.
3. Ref 1 is filled automatically from the active image if no explicit primary reference is set yet.
4. Enter a prompt and generate.
5. A new node is created with its own metadata, references, result images, and layer information.

### Navigate History

- `A`: hold to preview lineage
- `Up` / `Down`: move backward or forward through the branch while holding `A`. From the original image, `A` opens the next step last visited
- `Space`: jump to the currently previewed lineage node while holding `A`

### Edit Layer Masks

In the generation sidebar:

- `X`: switch brush mode between `Hide` and `Reveal`
- `Z`: toggle `Mask View` / `Live View`
- `Ctrl+Z`: undo last mask stroke
- `Ctrl+Y`: redo it
- `Ctrl+drag`: pan the canvas when zoomed in

There is also a dedicated `Layer Mask Studio` tab for branch-wide mask editing.

### Export

From the active node you can export:

- Quick PNG
- Layer package folder
- PSD with positioned layers

From the project list, a whole project can be exported to a `.gsproject` file and imported back, with its images, masks, prompts, and history. The API key is never part of it.

## Pixel Density Overlay

The title bar has a Pixel Density button that shows a heatmap over the image.

- It is off by default
- Its menu has the opacity slider, the visible range, and the legend
- Density is computed per layer from generated pixel dimensions versus the layer coverage area

## Workspace Data

Sessions are stored locally inside the Electron renderer profile through IndexedDB.

- Workspace metadata: `boldbrush_workspaces`
- Image blobs: `boldbrush-blobs` (separate IDB store, native Blob format)
- Legacy migration key: `boldbrush_history`

Images are automatically extracted from workspace JSON and stored as native Blobs in a dedicated IndexedDB store. This keeps workspace saves fast (~50 KB metadata instead of hundreds of MB of inline base64). Migration from older inline formats is automatic on first load.

## Project Structure

```text
electron/                Main process + preload
public/                  Icons and static assets
src/
  components/            Shared UI and editor components
  services/              Gemini, export, rendering, blob store, and utility services
  stores/                Pinia application state
  views/                 Main app views
  workers/               Web Workers (PSD export, previews, scaling)
tests/                   Tests, run in the real app
```

## Test

```bash
npm test
```

The tests open the real app in a hidden window with an empty data folder and a simulated Google. They run before each publication.

## Build

Create a packaged desktop build without publishing:

```bash
npm run build
```

Create an unpacked app build:

```bash
npm run build:dir
```

## Publish

Auto updates are configured for GitHub Releases on:

- `zerr0o/gemini-super-power`

To publish a release:

1. Make sure the GitHub repository has been renamed to `gemini-super-power`.
2. Create a GitHub token with release upload permissions.
3. Copy [`.env.publish.example`](./.env.publish.example) to `.env.publish.local`.
4. Paste your token into:

```env
GH_TOKEN=your_github_token
```

5. Run:

```bash
npm run publish
```

The publish script reads `.env.publish.local` first, then `.env.publish`, and only falls back to the current terminal environment if no project-specific publish file exists.

## Auto Update Behavior

- Packaged builds check for updates automatically on startup
- Updates download in the background
- Downloaded updates install on quit
- Users can also trigger `Install & Restart` from `Application Settings`

## Packaging Notes

- Product name: `Gemini Super Power`
- App ID: `com.geminisuperpower.app`
- Windows target: `NSIS`
- Output folder: `release/<version>/`

## Troubleshooting

### `spawn EPERM` during build

Some build steps require running outside the desktop sandbox. If `vite build` or `electron-builder` fails with `spawn EPERM`, rerun with elevated permissions from the Codex desktop workflow.

### Auto updates do not trigger

Check the following:

- The packaged app was built from a release configuration
- The GitHub repository exists under the renamed slug
- Release assets and update metadata were published successfully
- The user is running an installed packaged build, not the dev server
- The published version is newer than the installed one according to semver

### History is missing after a crash

Workspace data is only persistent after a successful IndexedDB save. If the app was reloaded while persistence was failing, the missing nodes may not be recoverable automatically.

## License

This project is licensed under [CC BY-NC 4.0](./LICENSE) (Creative Commons Attribution-NonCommercial 4.0 International).

## Current Version

- `0.5.1`
