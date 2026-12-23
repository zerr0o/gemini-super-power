import { $, $$, addImage, drag, equal, generate, host, mockGoogle, near, ok, picture, pixels, saved, snapshot, sourceOf, store, until, useModel, wait } from './helpers.js';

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
