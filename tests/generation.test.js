import { $, $$, activePrompt, addImage, button, drag, equal, fill, generate, mockGoogle, near, node, ok, picture, pixels, saved, shownImage, sizeOf, store, until, useModel, wait } from './helpers.js';

const ratioOf = request => request.config.imageConfig.aspectRatio;
const sizeOfRequest = request => request.config.imageConfig.imageSize;
const buttons = () => ['Retry', 'Cancel', 'Generate Art'].filter(text => button(text, $('aside.border-l')));

async function exported() {
  const { buildBranchLayerStack, renderStack } = await import('/src/services/layerExport.ts');
  return (await renderStack(await buildBranchLayerStack(store().nodes, store().activeNodeId))).toDataURL();
}

export default {
  'Auto Snap follows the image without a zone': async () => {
    const requests = await mockGoogle();
    addImage('landscape', { width: 1500, height: 1000 });
    await wait(300);
    await generate('one');
    // A result of another shape is displayed over the whole document, so the ratio stays the one of the photo.
    await generate('two');
    addImage('portrait', { width: 800, height: 1200 });
    await wait(300);
    await generate('three');
    equal(requests.map(ratioOf), ['3:2', '3:2', '2:3'], 'ratios');
    button('Auto Snap').click();
    await wait(50);
    button('16:9').click();
    await wait(50);
    await generate('four');
    equal(ratioOf(requests[3]), '16:9', 'ratio picked by hand');
  },

  'the zone is replaced and faded, on screen and in exports': async () => {
    await mockGoogle(() => picture(300, 300, '#00f'));
    await useModel('gemini-nano-banana-3');
    store().addNode({ parentId: null, prompt: 'photo', model: 'Local', createdAt: Date.now(), blobBase64: picture(1500, 1000, '#f00'), finalImageSize: { width: 1500, height: 1000 }, finalResultThumbnailBase64: picture(150, 100, '#f00') });
    await wait(400);
    ok($('#auto-mask').checked, 'Auto mask is on by default');
    await drag([0.25, 0.2], [0.65, 0.8]);
    const { modificationBox: box } = await generate('blue');
    await wait(900);
    const at = (u, v) => [(box.x + u * box.w) / 1500, (box.y + v * box.h) / 1000];
    const points = [at(0.5, 0.5), at(0.1, 0.5), at(0.003, 0.5), at(-0.05, 0.5)];
    const wanted = [[0, 0, 255, 255], [128, 0, 127, 255], [255, 0, 0, 255], [255, 0, 0, 255]];
    near(await pixels(await shownImage(), points), wanted, 4, 'on screen');
    near(await pixels(await exported(), points), wanted, 4, 'in the export');
  },

  'the fade spares the sides that touch the edge of the photo': async () => {
    addImage('photo');
    await drag([0, 0.3], [0.4, 1]);
    const box = $('[data-tour=canvas] .cursor-move').getBoundingClientRect();
    const sharp = $('[data-sharp-zone]').getBoundingClientRect();
    const side = Math.min(box.width, box.height);
    near([sharp.left - box.left, sharp.top - box.top, box.right - sharp.right, box.bottom - sharp.bottom].map(value => value / side), [0, 0.2, 0.2, 0], 0.02, 'fade widths');
  },

  'heavy references are reduced, after a warning': async () => {
    const requests = await mockGoogle();
    await useModel('gemini-nano-banana-3');
    addImage('photo', { width: 5400, height: 3600 });
    await wait(500);
    button('2K').click();
    await fill($('[data-tour=prompt]'), 'smaller');
    const dialog = $('dialog[aria-labelledby=reduction-title]');
    const start = $('[data-tour=generate]');
    start.click();
    await until(() => dialog.open, 'the warning');
    ok(dialog.innerText.includes('5400 × 3600'), 'the warning shows the size');
    button('Cancel', dialog).click();
    await until(() => !start.disabled, 'the cancel');
    equal([requests.length, $('[data-tour=prompt]').value], [0, 'smaller'], 'nothing is sent and the prompt stays');
    await generate();
    const [width, height] = await sizeOf(`data:${requests[0].images[0].mimeType};base64,${requests[0].images[0].data}`);
    near([width * height / 2048 ** 2, width / height], [1, 1.5], 0.01, 'size sent');
    ok(requests[0].bytes < 20_000_000, 'the request stays under 20 MB');
  },

  '4K variations are sent one at a time, 1K together': async () => {
    let running = 0;
    let most = 0;
    const requests = await mockGoogle(async () => {
      most = Math.max(most, running += 1);
      await wait(700);
      running -= 1;
      return picture(300, 200, '#0a0');
    });
    await useModel('gemini-nano-banana-3');
    addImage('photo');
    await wait(300);
    button('×2').click();
    button('4K').click();
    await wait(50);
    await generate('a');
    equal([most, requests.length], [1, 2], '4K');
    most = 0;
    store().setActiveNode(node('photo').id);
    button('1K').click();
    await wait(300);
    await generate('b');
    equal([most, requests.map(sizeOfRequest)], [2, ['4K', '4K', '1K', '1K']], '1K');
  },

  'a refusal keeps the prompt and explains itself': async () => {
    const requests = await mockGoogle((_request, count) => count === 1 ? 504 : picture(300, 200, '#0a0'));
    addImage('photo');
    await wait(300);
    const report = console.error;
    console.error = () => {};
    await generate('try');
    console.error = report;
    ok(document.body.innerText.includes('Google timed out (504)'), 'the message');
    equal([store().nodes.length, $('[data-tour=prompt]').value, requests.length], [1, 'try', 1], 'no image, no automatic retry');
    await generate();
    equal([store().nodes.length, $('[data-tour=prompt]').value], [2, ''], 'second attempt');
  },

  'Retry restores everything, Cancel puts the draft back': [
    async () => {
      const requests = await mockGoogle(() => picture(300, 300, '#00f', { detail: true }));
      equal(buttons(), ['Generate Art'], 'no Retry without a generated image');
      const photo = addImage('photo');
      await drag([0.3, 0.2], [0.7, 0.8]);
      $('[data-tour=canvas] button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await until(() => store().referenceImages.length === 1, 'the zone');
      store().addReferenceImage(picture(300, 300, '#f0f', { detail: true }));
      await useModel('gemini-nano-banana-3');
      button('2K').click();
      button('High').click();
      const first = await generate('red cat');
      await useModel('gemini-3-pro-image');
      button('1K').click();
      await fill($('[data-tour=prompt]'), 'my draft');
      store().addReferenceImage(picture(300, 300, '#0ff', { detail: true }));
      await wait(100);
      button('Retry').click();
      await wait(500);
      equal([activePrompt(), $('[data-tour=prompt]').value, $('#image-model').value, store().referenceImages.map(ref => ref.kind), store().referenceImages[0].crop],
        ['photo', 'red cat', 'gemini-nano-banana-3', ['crop', 'upload'], first.modificationBox], 'restored');
      equal([buttons(), document.activeElement === $('[data-tour=prompt]')], [['Cancel', 'Generate Art'], true], 'ready to edit');
      button('Cancel', $('aside.border-l')).click();
      await wait(400);
      equal([activePrompt(), $('[data-tour=prompt]').value, $('#image-model').value, store().referenceImages.length], ['red cat', 'my draft', 'gemini-3-pro-image', 1], 'cancelled');
      button('Retry').click();
      await wait(400);
      const second = await generate('blue cat');
      equal([second.parentId, second.modificationBox, requests.length], [photo, first.modificationBox, 2], 'the new attempt sits beside the first');
      equal([requests[1].images.length, sizeOfRequest(requests[1]), requests[1].config.thinkingConfig.thinkingLevel], [2, '2K', 'HIGH'], 'same request');
      await saved();
      return first.modificationBox;
    },
    async box => {
      const requests = await mockGoogle(() => picture(300, 300, '#00f', { detail: true }));
      store().setActiveNode(node('red cat').id);
      await wait(500);
      button('Retry').click();
      await wait(500);
      equal([$('[data-tour=prompt]').value, store().referenceImages.map(ref => ref.crop), button('High').className.includes('bg-primary')], ['red cat', [box, null], true], 'after a restart');
      const third = await generate('green cat');
      equal([third.modificationBox, requests[0].images.length], [box, 2], 'and it generates');
    },
  ],

  'an image made from text alone can be retried': async () => {
    await mockGoogle();
    const first = await generate('from nothing');
    button('Retry').click();
    await wait(300);
    equal([activePrompt(), $('[data-tour=prompt]').value], [null, 'from nothing'], 'back to an empty canvas');
    const second = await generate('from nothing, again');
    equal([first.parentId, second.parentId, store().nodes.length], [null, null, 2], 'two first images');
  },

  'an image can be enlarged, and the document grows with it': [
    async () => {
      const requests = await mockGoogle(request => request.config.imageConfig.task === 'UPSCALE'
        ? picture(2400, 1600, '#0a0', { detail: true }) : picture(400, 400, '#00f', { detail: true }));
      await useModel('gemini-nano-banana-3');
      const photo = addImage('photo');
      await drag([0.1, 0.1], [0.5, 0.7]);
      const zone = await generate('blue');
      await wait(300);
      const size = text => button(text, $('#upscale-options'));
      $('[aria-label=Upscale]').click();
      await wait(80);
      equal(['2K', '4K', '8K'].map(text => size(text).disabled), [false, false, true], '8K needs a larger image first');
      size('4K').click();
      await until(() => store().nodes.length === 3, 'the enlarged image');
      await wait(400);
      const [, request] = requests;
      equal([request.prompt, request.config.imageConfig, request.images.length], [null, { imageSize: '4K', task: 'UPSCALE' }, 1], 'request: one image, no prompt, no ratio');
      equal(await sizeOf(`data:${request.images[0].mimeType};base64,${request.images[0].data}`), [1200, 800], 'the whole image is sent, with the zone');
      equal([activePrompt(), store().nodes[2].parentId, buttons()], ['Upscaled to 4K', zone.id, ['Generate Art']], 'result');
      equal(await sizeOf(await exported()), [2400, 1600], 'the export has the new size');
      await drag([0.5, 0.5], [0.9, 0.9]);
      const later = await generate('blue again');
      equal([later.modificationBox.originalWidth, later.finalImageSize.width], [2400, 2400], 'later zones use the new size');
      near(await pixels(await exported(), [[later.modificationBox.x / 2400 + 0.1, 0.7], [0.2, 0.2]]), [[0, 0, 255, 255], [0, 170, 0, 255]], 3, 'and land in the right place');
      store().setActiveNode(zone.id);
      await wait(300);
      equal(await sizeOf(await exported()), [1200, 800], 'earlier steps keep theirs');
      await saved();
      return photo;
    },
    async () => {
      store().setActiveNode(node('blue again').id);
      equal(await sizeOf(await exported()), [2400, 1600], 'after a restart');
    },
  ],

  'a transparent image stays transparent': async () => {
    const requests = await mockGoogle(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 400;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f80';
      ctx.fillRect(100, 100, 200, 200);
      return canvas.toDataURL();
    });
    equal(button('Transparent'), undefined, 'only offered by a model that supports it');
    await useModel('gemini-nano-banana-3');
    addImage('photo', { width: 800, height: 800 });
    await wait(300);
    button('Transparent').click();
    await wait(50);
    await generate('cut out');
    await wait(500);
    equal(requests[0].config.imageConfig.background, 'TRANSPARENT', 'request');
    const points = [[0.5, 0.5], [0.05, 0.05]];
    const wanted = [[255, 136, 0, 255], [0, 0, 0, 0]];
    near(await pixels(await exported(), points), wanted, 2, 'export: the photo below does not show through');
    near(await pixels(await until(() => shownImage().then(image => image.src.startsWith('blob:') && image), 'the preview'), points), wanted, 2, 'screen');
    ok($('[data-tour=canvas] .checkerboard'), 'a checkerboard shows the transparency');
    await drag([0.3, 0.3], [0.7, 0.7]);
    ok(button('Transparent').disabled, 'not offered for a zone');
    await generate('zone');
    equal(requests[1].config.imageConfig.background, undefined, 'and not asked for one');
  },

  'the last model chosen is remembered, even offline': [
    async () => {
      await useModel('gemini-3-pro-image');
    },
    async () => {
      equal($('#image-model').value, 'gemini-3-pro-image', 'model');
    },
  ],

  'the sidebar fits a full screen window without scrolling': async () => {
    const { host } = await import('./helpers.js');
    await host('resize', 2048, 1097);
    addImage('photo');
    await useModel('gemini-nano-banana-3');
    await wait(400);
    const panel = $('[data-tour=prompt]').closest('.overflow-y-auto');
    ok(panel.scrollHeight <= panel.clientHeight, `scrolls: ${panel.scrollHeight} > ${panel.clientHeight}`);
    equal($$('aside button').filter(entry => /^\d+:\d+$/.test(entry.textContent.trim())).length, 0, 'the ratio grid is hidden by Auto Snap');
  },
};
