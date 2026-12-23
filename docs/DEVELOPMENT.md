# Development guide

How to run, test, build and publish Gemini Super Power. To use the app, see the [README](../README.md). The architecture is described in [CLAUDE.md](../CLAUDE.md).

## Requirements

- Node.js 20 or newer, with npm
- A Google AI Studio API key to generate images

Only the Windows installer is published. `electron-builder.json5` also has macOS and Linux targets, but they are not tested.

## Run

```bash
npm install
npm run dev
```

Paste your API key in **Settings**, or set it in a `.env` file:

```env
VITE_GEMINI_API_KEY=AIzaSy...
```

Only one instance can run at a time, because all of them share the same data folder. Close the installed app before starting the development one.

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

Releases are published on GitHub, and installed apps update from there.

1. Create a GitHub token that can upload releases.
2. Copy [`.env.publish.example`](../.env.publish.example) to `.env.publish.local`, and paste the token:

```env
GH_TOKEN=your_github_token
```

3. Set the new version with `npm version <version> --no-git-tag-version`, commit, and push. The script refuses to publish commits that are not pushed.
4. Run:

```bash
npm run publish
```

The token is read from `.env.publish.local`, then `.env.publish`, then the terminal environment.

### Automatic updates

- Installed apps check for updates at startup and download them in the background.
- An update installs when the app closes, or from **Settings** with `Install & Restart`.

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

## Project data

Projects are stored on the computer, in the IndexedDB database of the app:

- `boldbrush_workspaces`: projects, versions, prompts and masks
- `boldbrush-blobs`: the images, read only when they are needed
- `boldbrush_history`: format of the first versions, converted at startup

## Troubleshooting

### `spawn EPERM` during a build

Some build steps start other programs, which a sandboxed terminal can block. Run the command again in a normal terminal.

### Automatic updates do not start

- The app must be installed. The development server never updates.
- The published version must be higher than the installed one.
- The release needs its installer, its `.blockmap` file and `latest.yml`.

### Images are missing after a crash

A project is saved half a second after each change. A red alert appears when a save fails: export your images before closing the app.
