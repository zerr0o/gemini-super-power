import { $, addImage, canvasImage, host, ok, shownImage, until, wait } from './helpers.js';

const WIDTH = 6000;
const HEIGHT = 4000;
async function heavyPhoto(color) {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const { putBlob } = await import('/src/services/blobStore.ts');
  return putBlob(await canvas.convertToBlob({ type: 'image/jpeg' }));
}

/** Colors seen at several points of the view that are always inside the zoomed image. */
async function visible() {
  const view = $('[data-tour=canvas]').getBoundingClientRect();
  const seen = [];
  for (const [x, y] of [[0.5, 0.5], [0.4, 0.45], [0.6, 0.55]]) seen.push(await host('colorAt', view.left + view.width * x, view.top + view.height * y));
  return seen;
}
const isPhoto = colors => colors.every(([r, g, b]) => Math.abs(r - 160) < 6 && Math.abs(g - 40) < 6 && Math.abs(b - 40) < 6);
const level = () => $('#canvas-tools span').textContent.trim();

export default {
  'the image never disappears while zooming in and out': async () => {
    const size = { width: WIDTH, height: HEIGHT, color: '#a02828' };
    const photo = addImage('photo', { ...size, blobBase64: await heavyPhoto('#a02828') });
    addImage('edit', { parent: photo, ...size, blobBase64: await heavyPhoto('#a02828') });
    await shownImage();
    await until(() => canvasImage()?.src.startsWith('blob:'), 'the preview');
    await wait(500);
    const problems = [];
    const check = async when => { const colors = await visible(); if (!isPhoto(colors)) problems.push(`${when} at ${level()}: ${JSON.stringify(colors)}`); };
    const scroll = async (steps, direction, pause) => {
      for (let i = 0; i < steps; i += 1) {
        const view = $('[data-tour=canvas]').getBoundingClientRect();
        $('[data-tour=canvas]').dispatchEvent(new WheelEvent('wheel', { deltaY: -120 * direction, clientX: view.left + view.width / 2, clientY: view.top + view.height / 2, bubbles: true, cancelable: true }));
        await wait(pause);
        await check(direction > 0 ? 'zooming in' : 'zooming out');
      }
    };
    const rest = async () => { for (let i = 0; i < 9; i += 1) { await wait(200); await check('waiting'); } };
    for (let round = 0; round < 1; round += 1) {
      await scroll(30, 1, 15);
      await rest();
      await scroll(20, -1, 30);
      await rest();
      await scroll(10, -1, 30);
      await rest();
    }
    ok(!problems.length, `${problems.length} times without the image\n${problems.slice(0, 5).join('\n')}`);
  },

  'an enlarged transparent logo stays visible while zooming, with Compare on': async () => {
    // A ring and its inside: one is the logo, the other must be the grid.
    const logo = (size, color) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, size * 0.48, size, size * 0.04);
      return canvas.toDataURL();
    };
    const root = addImage('logo', { width: 1200, height: 1200, blobBase64: logo(1200, '#a02828') });
    addImage('Upscaled to 8K', { parent: root, width: 8192, height: 8192, blobBase64: logo(8192, '#2828a0'), isUpscale: true });
    await until(() => canvasImage()?.src.startsWith('blob:'), 'the preview');
    $('[aria-label=Compare]').click();
    await until(() => $('[data-tour=canvas] .checkerboard.pointer-events-none img')?.src.startsWith('blob:'), 'the comparison');
    await wait(500);
    const problems = [];
    const check = async () => {
      const view = $('[data-tour=canvas]').getBoundingClientRect();
      const at = (x, y) => host('colorAt', view.left + view.width * x, view.top + view.height * y);
      const [before, after, grid] = [await at(0.42, 0.5), await at(0.56, 0.5), await at(0.56, 0.7)];
      const near = (color, wanted) => color.every((value, i) => Math.abs(value - wanted[i]) < 8);
      if (!near(before, [160, 40, 40]) || !near(after, [40, 40, 160]) || Math.max(...grid) > 60) problems.push(`${level()}: ${JSON.stringify([before, after, grid])}`);
    };
    for (const [steps, direction] of [[30, 1], [6, -1], [14, -1], [10, -1]]) {
      for (let i = 0; i < steps; i += 1) {
        const view = $('[data-tour=canvas]').getBoundingClientRect();
        $('[data-tour=canvas]').dispatchEvent(new WheelEvent('wheel', { deltaY: -120 * direction, clientX: view.left + view.width / 2, clientY: view.top + view.height / 2, bubbles: true, cancelable: true }));
        await wait(20);
        await check();
      }
      for (let i = 0; i < 8; i += 1) { await wait(200); await check(); }
    }
    ok(!problems.length, `${problems.length} times without the image\n${problems.slice(0, 5).join('\n')}`);
  },
};
