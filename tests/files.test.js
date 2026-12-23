import { $, $$, addImage, button, drag, equal, generate, host, mockGoogle, near, ok, picture, pixels, saved, snapshot, store, storedBlobs, until, wait } from './helpers.js';

const bytesOf = async name => Uint8Array.from(atob(await host('readFile', name)), letter => letter.charCodeAt(0));
const list = () => $('dialog[aria-labelledby=projects-title]');
async function openProjects() {
  if (!list()) $('header button[title=Projects]').click();
  await until(() => list()?.open, 'the project list');
}
async function pickProject(file) {
  await openProjects();
  list().querySelector('input[type=file]').id = 'project-input';
  await host('pick', '#project-input', file);
}

/** Same project, whatever the ids: links between images are compared by position. */
function shape({ nodes, references, active }) {
  const place = id => nodes.findIndex(entry => entry[0] === id);
  return { references, active: place(active), nodes: nodes.map(([id, parent, ...rest]) => [place(id), place(parent), ...rest]) };
}

async function build() {
  await mockGoogle(() => picture(400, 400, '#00f', { detail: true }));
  store().renameWorkspace(store().activeWorkspaceId, 'My photo: été');
  addImage('photo');
  await drag([0.2, 0.2], [0.6, 0.8]);
  await generate('blue');
  store().addReferenceImage(picture(350, 350, '#f80', { detail: true }));
  await wait(200);
}

export default {
  'a project survives an export and an import': [
    async () => {
      await build();
      await saved();
      const before = shape(await snapshot());
      await openProjects();
      list().querySelector('[title="Export to a file"]').click();
      const status = await until(() => list().querySelector('[role=status]')?.textContent.trim(), 'the end of the export');
      ok(/Saved to .*\.gsproject/.test(status), status);
      const file = status.replace('Saved to ', '');
      const bytes = await bytesOf(file.split(/[\\/]/).pop());
      ok(!new TextDecoder().decode(bytes.slice(0, 300_000)).includes('"test"'), 'the API key is not in the file');
      return { before, file };
    },
    async ({ before, file }) => {
      const original = await snapshot();
      const images = (await storedBlobs()).length;
      await pickProject(file);
      await until(() => !list() && store().workspaces.length === 2, 'the import');
      equal(store().activeWorkspace.name, 'My photo: été (imported)', 'name');
      const copy = await snapshot();
      equal(shape(copy), before, 'content');
      ok(copy.nodes.every(entry => !original.nodes.some(other => other[0] === entry[0])), 'the copy has its own ids');
      equal((await storedBlobs()).length, images * 2, 'and its own images');
      // The original can go without harming the copy.
      store().deleteWorkspace(store().workspaces.find(entry => entry.name === 'My photo: été').id);
      await saved();
      return before;
    },
    async before => equal(shape(await snapshot()), before, 'after a restart without the original'),
  ],

  'a damaged or foreign file is refused, with a reason': async () => {
    await build();
    await openProjects();
    list().querySelector('[title="Export to a file"]').click();
    const file = (await until(() => list().querySelector('[role=status]')?.textContent.trim(), 'the export')).replace('Saved to ', '').split(/[\\/]/).pop();
    const encode = bytes => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
    const bytes = await bytesOf(file);
    const before = (await storedBlobs()).length;
    for (const [name, content, reason] of [
      ['cut.gsproject', bytes.slice(0, -10), 'incomplete'],
      ['header.gsproject', bytes.slice(0, 60), 'incomplete'],
      ['photo.gsproject', new TextEncoder().encode('not a project at all, just some text'), 'not a Gemini Super Power project'],
    ]) {
      await pickProject(await host('writeFile', name, encode(content)));
      await until(() => list().querySelector('[role=status]')?.textContent.includes(reason), `${name}: ${reason}`);
    }
    equal([store().workspaces.length, (await storedBlobs()).length], [1, before], 'nothing was added');
  },

  'cancelling an export changes nothing': async () => {
    addImage('photo');
    await wait(300);
    await host('refuseNextSave');
    button('PNG').click();
    await until(() => button('Exporting'), 'the export');
    await until(() => button('PNG'), 'the button to come back');
  },

  'PNG, PSD and layer exports have the right content': async () => {
    await build();
    button('PNG').click();
    await until(() => button('Saved'), 'the PNG');
    const project = store().activeWorkspace.name;
    const png = $$('a').length; // Downloads never leave a link behind.
    equal(png, 0, 'links');
    const names = await host('listFiles');
    const file = extension => names.find(name => name.endsWith(extension));
    const box = store().nodes[1].modificationBox;
    const middle = [(box.x + box.w / 2) / 1200, (box.y + box.h / 2) / 800];
    near(await pixels(`data:image/png;base64,${await host('readFile', file('.png'))}`, [middle, [0.9, 0.1]]), [[0, 0, 255, 255], [170, 51, 51, 255]], 2, 'PNG pixels');
    await until(() => button('PNG'), 'the PNG button to come back');
    button('PSD').click();
    await until(() => button('Saved'), 'the PSD');
    const psd = await bytesOf((await host('listFiles')).find(name => name.endsWith('.psd')));
    const view = new DataView(psd.buffer);
    equal([String.fromCharCode(...psd.slice(0, 4)), view.getUint32(14), view.getUint32(18), view.getInt16(42)], ['8BPS', 800, 1200, 2], 'PSD header: size and layers');
    button('Layers').click();
    const [folder] = await until(async () => { const all = await host('savedFolders'); return all.length && all; }, 'the layer package');
    equal(folder.files.map(entry => entry.relativePath).sort(), [
      'final/final.png', 'layers/000-root.png', 'layers/001-edit 1.png', 'manifest.json', 'masks/001-edit 1.png',
      'nodes/000-root/final.png', 'nodes/001-edit 1/final.png', 'nodes/001-edit 1/gemini.png', 'root/root.png',
    ], 'files');
    const content = path => folder.files.find(entry => entry.relativePath === path).contents;
    equal(await pixels(content('nodes/001-edit 1/final.png'), [middle]), await pixels(content('final/final.png'), [middle]), 'final image of the step');
    ok(project, 'project');
  },
};
