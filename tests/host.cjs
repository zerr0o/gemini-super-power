// Electron side of the tests: opens the window and plays the part of the main process.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const { TEST_URL, TEST_FILES, TEST_FILTER, TEST_DATA } = process.env;
const STEP_TIMEOUT = 90_000;
app.setPath('userData', TEST_DATA);

let win;
let saved = [];
let refuseNextSave = false;
const updaterState = { enabled: false, status: 'disabled', currentVersion: 'test', availableVersion: null, progress: null, message: '', feedUrl: null };
ipcMain.handle('app-updater:get-state', () => updaterState);
ipcMain.handle('app-updater:check', () => updaterState);
ipcMain.handle('desktop:save-directory-files', (_event, payload) => { saved.push(payload); return '/saved/folder'; });

const commands = {
  savedFolders: () => saved,
  refuseNextSave: () => { refuseNextSave = true; },
  resize: (width, height) => win.setContentSize(width, height),
  // Real input events, for what a synthetic DOM event cannot trigger.
  press: keyCode => { for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode }); },
  writeFile: (name, base64) => {
    const file = path.join(TEST_DATA, name);
    writeFileSync(file, Buffer.from(base64, 'base64'));
    return file;
  },
  listFiles: () => readdirSync(TEST_DATA).filter(name => /\.(png|psd|gsproject)$/.test(name)),
  readFile: name => readFileSync(path.join(TEST_DATA, name)).toString('base64'),
  async pick(selector, file) {
    const cdp = win.webContents.debugger;
    if (!cdp.isAttached()) cdp.attach('1.3');
    const { root } = await cdp.sendCommand('DOM.getDocument');
    const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
    await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] });
  },
  /** Color really displayed at a point of the page. */
  async colorAt(x, y) {
    const shot = await win.webContents.capturePage();
    const [width, height] = win.getContentSize();
    const pixels = shot.toBitmap();
    const scale = Math.sqrt(pixels.length / 4 / (width * height));
    const at = (Math.round(y * scale) * Math.round(width * scale) + Math.round(x * scale)) * 4;
    return [pixels[at + 2], pixels[at + 1], pixels[at]];
  },
  screenshot: async name => {
    mkdirSync(path.join(__dirname, 'output'), { recursive: true });
    writeFileSync(path.join(__dirname, 'output', `${name}.png`), (await win.webContents.capturePage()).toPNG());
  },
};
ipcMain.handle('test', (_event, name, ...args) => commands[name](...args));

function evaluate(code) {
  return Promise.race([
    win.webContents.executeJavaScript(code),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out.')), STEP_TIMEOUT)),
  ]);
}

async function open(partition) {
  win?.destroy();
  saved = [];
  for (const name of commands.listFiles()) unlinkSync(path.join(TEST_DATA, name));
  const { webRequest } = session.fromPartition(partition);
  // Tests must never reach Google.
  webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_details, done) => done({ cancel: true }));
  session.fromPartition(partition).removeAllListeners('will-download');
  session.fromPartition(partition).on('will-download', (_event, item) => {
    if (refuseNextSave) {
      refuseNextSave = false;
      item.cancel();
      win.webContents.send('desktop:download-done', { url: item.getURL(), state: 'cancelled', path: '' });
      return;
    }
    item.setSavePath(path.join(TEST_DATA, item.getFilename()));
    item.once('done', (_done, state) => win.webContents.send('desktop:download-done', { url: item.getURL(), state, path: item.getSavePath() }));
  });
  win = new BrowserWindow({
    show: false, width: 1600, height: 1000, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, partition, preload: path.join(__dirname, 'preload.cjs') },
  });
  await win.loadURL(TEST_URL);
  await evaluate("localStorage.setItem('boldbrush_show_onboarding', 'false')");
  await win.loadURL(TEST_URL);
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  let failed = 0;
  let count = 0;
  for (const file of TEST_FILES.split(',')) {
    await open(`list-${file}`);
    const tests = await evaluate(`import('/tests/${file}').then(m => Object.entries(m.default).map(([name, steps]) => [name, [steps].flat().length]))`);
    for (const [name, steps] of tests) {
      if (TEST_FILTER && !`${file} ${name}`.toLowerCase().includes(TEST_FILTER.toLowerCase())) continue;
      const started = Date.now();
      count += 1;
      try {
        await open(`test-${count}`);
        let previous = null;
        for (let step = 0; step < steps; step += 1) {
          // Each further step runs after a restart of the page, with what the step before returned.
          if (step) await win.loadURL(TEST_URL);
          previous = JSON.parse(await evaluate(`import('/tests/helpers.js').then(h => h.runStep(${JSON.stringify(file)}, ${JSON.stringify(name)}, ${step}, ${JSON.stringify(previous)}))`));
        }
        console.log(`  ok    ${file.replace('.test.js', '')}: ${name} (${Date.now() - started} ms)`);
      } catch (error) {
        failed += 1;
        console.log(`  FAIL  ${file.replace('.test.js', '')}: ${name}\n        ${String(error?.stack ?? JSON.stringify(error)).split('\n    at ')[0].replaceAll('\n', '\n        ')}`);
      }
    }
  }
  console.log(`\n${count - failed} passed, ${failed} failed`);
  app.exit(failed || !count ? 1 : 0);
}).catch(error => {
  console.log(error);
  app.exit(1);
});
