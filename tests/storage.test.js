import { $, $$, addImage, canvasImage, drag, equal, generate, host, mockGoogle, near, node, ok, picture, pixels, saved, shownImage, snapshot, sourceOf, store, storedBlobs, until, useModel, wait } from './helpers.js';

const zone = { x: 0, y: 0, w: 600, h: 600, originalWidth: 1200, originalHeight: 800 };

export default {
  'projects are identical after a restart': [
    async () => {
      store().renameWorkspace(store().activeWorkspaceId, 'First');
      const root = addImage('root');
      addImage('patch', {
        parent: root, modificationBox: zone, geminiResultBase64: picture(500, 500, '#00f', { detail: true }),
        referenceSnapshots: [{ id: 'r', dataUrl: picture(300, 300, '#0f0', { detail: true }), kind: 'crop', sourceNodeId: root, sourceUri: null, crop: zone }],
      });
      store().setNodeLayerMask(store().activeNodeId, { dataUrl: picture(600, 600, '#777', { detail: true }), width: 600, height: 600 });
      store().setPrimaryReferenceImage(picture(320, 320, '#ff0', { detail: true }));
      const first = await snapshot();
      await saved();
      store().createWorkspace('Second');
      addImage('other');
      const second = await snapshot();
      await saved();
      ok(!store().isSaveFailing, 'the save failed');
      return { first, second };
    },
    async ({ first, second }) => {
      equal(await snapshot(), second, 'last opened project');
      await store().setActiveWorkspace(store().workspaces.find(entry => entry.name === 'First').id);
      equal(await snapshot(), first, 'other project');
      // A save made now must not lose what was not loaded.
      store().renameWorkspace(store().activeWorkspaceId, 'First again');
      await saved();
      return { ...first, project: 'First again' };
    },
    async first => {
      await store().setActiveWorkspace(store().workspaces.find(entry => entry.name === 'First again').id);
      equal(await snapshot(), first, 'after a second restart');
    },
  ],

  'the latest version of a mask and of a reference is kept': [
    async () => {
      addImage('root');
      for (const color of ['#222', '#888']) {
        store().setNodeLayerMask(store().activeNodeId, { dataUrl: picture(600, 600, color, { detail: true }), width: 600, height: 600 });
        store().setPrimaryReferenceImage(picture(400, 400, color, { detail: true }));
        await saved();
      }
      return snapshot();
    },
    async before => equal(await snapshot(), before, 'project'),
  ],

  'work done after a zone generation is saved': [
    async () => {
      const requests = await mockGoogle(() => picture(400, 400, '#00f', { detail: true }));
      await useModel('gemini-nano-banana-3');
      addImage('photo');
      await drag([0.2, 0.2], [0.6, 0.8]);
      const result = await generate('blue square');
      ok(result.modificationBox && result.layerMask, 'the zone and its mask are stored');
      equal(requests.length, 1, 'requests');
      addImage('later', { parent: result.id });
      await saved();
      ok(!store().isSaveFailing, 'the save failed');
      return snapshot();
    },
    async before => {
      equal(before.nodes.length, 3, 'images before');
      equal(await snapshot(), before, 'project');
    },
  ],

  'a zone is stored alone, and variations share their references': [
    async () => {
      await mockGoogle(() => picture(400, 400, '#00f', { detail: true }));
      addImage('photo');
      await drag([0.2, 0.2], [0.6, 0.8]);
      $('[data-tour=canvas] button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await until(() => store().referenceImages.length === 1, 'the zone');
      $$('aside button').find(entry => entry.textContent.trim() === '×4').click();
      await generate('four');
      await saved();
      const results = store().nodes.slice(1);
      equal(results.map(entry => entry.blobBase64), ['', '', '', ''], 'no flattened copies');
      equal(new Set(results.map(entry => entry.referenceSnapshots[0].dataUrl)).size, 1, 'one reference for all');
      ok(results.every(entry => entry.finalResultThumbnailBase64?.startsWith('data:image/webp')), 'thumbnails');
      equal((await storedBlobs()).length, 1 + 1 + 4, 'photo, reference and four results on disk');
    },
    async () => {
      $('[title="Tools & Layers"]').click();
      await until(() => $$('main img').filter(image => image.offsetParent && image.naturalWidth).length >= 3, 'the inspector images');
      $('[title="Generation"]').click();
      near(await pixels(await until(() => canvasImage()?.src.startsWith('blob:') && canvasImage(), 'the preview'), [[0.4, 0.5], [0.9, 0.1]]), [[0, 0, 255, 255], [170, 51, 51, 255]], 4, 'drawn from the branch');
    },
  ],

  'space is freed at the next start, and only what was removed on purpose': [
    async () => {
      const { putBlob } = await import('/src/services/blobStore.ts');
      addImage('kept');
      const kept = store().activeWorkspaceId;
      await wait(5);
      store().createWorkspace('Removed');
      addImage('gone');
      await saved();
      const lost = await putBlob(new Blob(['unknown']));
      store().deleteWorkspace(store().activeWorkspaceId);
      await saved();
      equal((await storedBlobs()).length, 3, 'nothing disappears during the session');
      return { kept, lost };
    },
    async ({ kept, lost }) => {
      await until(async () => (await storedBlobs()).length === 2, 'the removed image to go');
      ok((await storedBlobs()).includes(lost.slice(6)), 'an unknown image is never deleted');
      equal([store().activeWorkspaceId, store().nodes[0].prompt], [kept, 'kept'], 'project');
      await sourceOf(store().nodes[0].blobBase64);
    },
  ],

  'copies kept by earlier versions can be freed, without changing an image': [
    async () => {
      // What 0.9 stored: a full copy for the zone, and the same full image twice for a plain generation.
      const photo = addImage('photo', { color: '#f00' });
      const box = { x: 300, y: 200, w: 400, h: 400, originalWidth: 1200, originalHeight: 800 };
      const patch = picture(400, 400, '#00f', { detail: true });
      addImage('zone', { parent: photo, modificationBox: box, geminiResultBase64: patch });
      const full = picture(1200, 800, '#0f0', { detail: true });
      addImage('full', { parent: photo, blobBase64: full, geminiResultBase64: full });
      addImage('orphan', { parent: 'missing', modificationBox: box, geminiResultBase64: picture(400, 400, '#ff0', { detail: true }) });
      await saved();
      equal((await storedBlobs()).length, 1 + 2 + 2 + 2, 'images on disk');
    },
    async () => {
      const before = await snapshot();
      $('[title=Settings]').click();
      const free = await until(() => $$('main button').find(entry => entry.textContent.trim().startsWith('Free ')), 'the offer');
      free.click();
      await saved();
      const after = await snapshot();
      const images = ({ nodes }) => nodes.map(([, , prompt, , , blob, gemini]) => [prompt, prompt === 'zone' ? null : blob, gemini]);
      equal(images(after), images(before), 'every image is the same');
      equal(node('zone').blobBase64, '', 'the copy of the zone is gone');
      ok(node('orphan').blobBase64, 'an image that cannot be drawn again keeps its copy');
      return images(after);
    },
    async images => {
      await until(async () => (await storedBlobs()).length === 5, 'the space to be released');
      equal((await snapshot()).nodes.map(([, , prompt, , , blob, gemini]) => [prompt, blob, gemini]), images, 'after a restart');
      store().setActiveNode(node('zone').id);
      const colors = () => canvasImage()?.src.startsWith('blob:') && pixels(canvasImage(), [[0.4, 0.5], [0.05, 0.05]]).then(values => values.flat().join(), () => '');
      await until(async () => await colors() === '0,0,255,255,255,0,0,255', 'the zone, still drawn');
    },
  ],

  'older images without a thumbnail get one': [
    async () => {
      addImage('old', { finalResultThumbnailBase64: null });
      await until(() => store().nodes[0], 'the image');
      await saved();
    },
    async () => {
      await until(() => store().nodes[0].finalResultThumbnailBase64?.startsWith('data:image/webp'), 'the thumbnail');
      await shownImage();
    },
  ],

  'a failing save is announced': async () => {
    addImage('photo');
    await saved();
    store().nodes[0].prompt = () => 'cannot be stored';
    store().setActiveNode(store().nodes[0].id);
    const real = console.error;
    console.error = () => {};
    await until(() => store().isSaveFailing, 'the failure');
    await wait(50);
    ok($('[role=alert]')?.textContent.includes('Saving failed'), 'the alert is shown');
    store().nodes[0].prompt = 'fixed';
    store().setActiveNode(store().nodes[0].id);
    await until(() => !store().isSaveFailing, 'the recovery');
    console.error = real;
    await wait(50);
    ok(!$('[role=alert]'), 'the alert is gone');
  },

  'the same file can be picked twice': async () => {
    const file = await host('writeFile', 'photo.png', picture(400, 300, '#a50', { detail: true }).split(',')[1]);
    $('aside input[type=file]').id = 'reference-input';
    for (const count of [1, 2]) {
      await host('pick', '#reference-input', file);
      await until(() => store().referenceImages.length === count, `reference ${count}`);
    }
    $$('main input[type=file]')[0].id = 'import-input';
    await host('pick', '#import-input', file);
    await until(() => store().nodes.length === 1, 'the import');
    near(await pixels(await sourceOf(store().nodes[0].blobBase64), [[0.1, 0.1]]), [[170, 85, 0, 255]], 1, 'imported pixels');
  },
};
