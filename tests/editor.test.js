import { $, addImage, drag, near, picture, shownImage, until, wait } from './helpers.js';

const zone = { x: 300, y: 200, w: 400, h: 400, originalWidth: 1200, originalHeight: 800 };
const INSIDE = [0.4, 0.4];
const OUTSIDE = [0.05, 0.05];
const colors = canvas => [INSIDE, OUTSIDE].map(([x, y]) => [...canvas.getContext('2d').getImageData(Math.round(x * canvas.width), Math.round(y * canvas.height), 1, 1).data]);

export default {
  'the mask editor keeps showing every layer': async () => {
    const photo = addImage('photo', { color: '#f00' });
    addImage('zone', {
      parent: photo, modificationBox: zone, geminiResultBase64: picture(400, 400, '#00f', { detail: true }),
      layerMask: { dataUrl: picture(400, 400, '#fff'), width: 400, height: 400, updatedAt: 1 },
    });
    await shownImage();
    await wait(600);
    for (const visit of ['first', 'second', 'third']) {
      $('[title^="Layer Mask (L)"]').click();
      const canvas = await until(() => $('[data-tour=canvas] canvas'), 'the editor');
      await wait(700);
      const stage = canvas.closest('[data-tour=canvas]');
      const box = canvas.getBoundingClientRect();
      // Every move of the pointer draws the layers again.
      for (let i = 0; i < 12; i += 1) {
        stage.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: box.left + 20 + i * 9, clientY: box.top + box.height - 40 }));
        await wait(40);
      }
      near(colors(canvas), [[0, 0, 255, 255], [255, 0, 0, 255]], 3, `${visit} visit`);
      $('[title^="Prompt Engine"]').click();
      await wait(250);
    }
    $('[title^="Layer Mask (L)"]').click();
    const canvas = await until(() => $('[data-tour=canvas] canvas'), 'the editor');
    await wait(500);
    await drag([0.38, 0.4], [0.42, 0.4]);
    await wait(500);
    near(colors(canvas)[0], [255, 0, 0, 255], 3, 'a stroke reveals the photo below');
  },
};
