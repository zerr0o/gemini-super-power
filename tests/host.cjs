// Electron side of the tests: opens the window and plays the part of the main process.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const { TEST_URL, TEST_FILES, TEST_FILTER, TEST_DATA } = process.env;
const STEP_TIMEOUT = 90_000;
app.setPath('userData', TEST_DATA);

let win;
let saved = [];
const updaterState = { enabled: false, status: 'disabled', currentVersion: 'test', availableVersion: null, progress: null, message: '', feedUrl: null };
ipcMain.handle('app-updater:get-state', () => updaterState);
ipcMain.handle('app-updater:check', () => updaterState);
ipcMain.handle('desktop:save-file', (_event, payload) => { saved.push(payload); return `/saved/${payload.defaultPath ?? 'file'}`; });
ipcMain.handle('desktop:save-directory-files', (_event, payload) => { saved.push(payload); return '/saved/folder'; });

const commands = {
  saved: () => saved,
  resize: (width, height) => win.setContentSize(width, height),
  // Real input events, for what a synthetic DOM event cannot trigger.
  press: keyCode => { for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode }); },
  writeFile: (name, base64) => {
    const file = path.join(TEST_DATA, name);
    writeFileSync(file, Buffer.from(base64, 'base64'));
    return file;
  },
  readFile: name => readFileSync(path.join(TEST_DATA, name)).toString('base64'),
  async pick(selector, file) {
    const cdp = win.webContents.debugger;
    if (!cdp.isAttached()) cdp.attach('1.3');
    const { root } = await cdp.sendCommand('DOM.getDocument');
    const { nodeId } = await cdp.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector });
    await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] });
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
  const { webRequest } = session.fromPartition(partition);
  // Tests must never reach Google.
  webRequest.onBeforeRequest({ urls: ['https://*/*'] }, (_details, done) => done({ cancel: true }));
  session.fromPartition(partition).removeAllListeners('will-download');
  session.fromPartition(partition).on('will-download', (_event, item) => {
    const name = item.getFilename();
    item.setSavePath(path.join(TEST_DATA, name));
    item.once('done', (_done, state) => win.webContents.send('desktop:download-done', { name, state }));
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
        console.log(`  FAIL  ${file.replace('.test.js', '')}: ${name}\n        ${String(error?.message ?? error).replaceAll('\n', '\n        ')}`);
      }
    }
  }
  console.log(`\n${count - failed} passed, ${failed} failed`);
  app.exit(failed || !count ? 1 : 0);
}).catch(error => {
  console.log(error);
  app.exit(1);
});
