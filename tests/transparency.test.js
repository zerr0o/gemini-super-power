import { $, addImage, button, drag, equal, generate, host, key, mockGoogle, near, node, ok, pixels, shownImage, store, until, useModel, wait } from './helpers.js';

/** A transparent picture with one colored square. Positions are fractions. */
function square(color, x, y, side = 0.2, size = 1000) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(x * size, y * size, side * size, side * size);
  return canvas.toDataURL();
}
const logo = (prompt, source, extra = {}) => addImage(prompt, { width: 1000, height: 1000, blobBase64: source, ...extra });
const LEFT = [0.2, 0.2];
const RIGHT = [0.7, 0.7];

async function onScreen([x, y]) {
  const box = (await shownImage()).getBoundingClientRect();
  return host('colorAt', box.left + x * box.width, box.top + y * box.height);
}
const isGrid = ([r, g, b]) => r === g && g === b && r > 20 && r < 50;
async function exported(points) {
  const { buildBranchLayerStack, renderStack } = await import('/src/services/layerExport.ts');
  return pixels((await renderStack(await buildBranchLayerStack(store().nodes, store().activeNodeId))).toDataURL(), points);
}

export default {
  'an imported transparent image shows the grid at once': async () => {
    logo('logo', square('#f00', 0.1, 0.1));
    await wait(500);
    near(await onScreen(LEFT), [255, 0, 0], 3, 'the logo');
    ok(isGrid(await onScreen(RIGHT)), `the grid, not ${await onScreen(RIGHT)}`);
  },

  'versions never show through each other': async () => {
    // Google can answer a transparent image with a transparent one, without being asked to.
    const requests = await mockGoogle(() => square('#00f', 0.6, 0.6));
    await useModel('gemini-nano-banana-3');
    logo('logo', square('#f00', 0.1, 0.1));
    await wait(400);
    await generate('blue version');
    equal(requests[0].config.imageConfig.background, undefined, 'the button is off');
    await wait(600);
    near(await onScreen(RIGHT), [0, 0, 255], 3, 'the new version');
    ok(isGrid(await onScreen(LEFT)), 'the old one is gone from the screen');
    equal(await exported([LEFT, RIGHT]), [[0, 0, 0, 0], [0, 0, 255, 255]], 'and from the export');
    await key('a');
    await until(() => $('[data-tour=canvas] .z-10 img')?.naturalWidth, 'the preview');
    await wait(400);
    near(await onScreen(LEFT), [255, 0, 0], 3, 'holding A shows the original');
    ok(isGrid(await onScreen(RIGHT)), 'without the current version behind it');
    await key('a', { type: 'keyup' });
    $('[aria-label=Compare]').click();
    await until(() => $('[data-tour=canvas] .checkerboard.pointer-events-none img')?.src.startsWith('blob:'), 'the comparison');
    await wait(400);
    near(await onScreen(LEFT), [255, 0, 0], 3, 'the original on the left');
    near(await onScreen(RIGHT), [0, 0, 255], 3, 'the new version on the right');
  },

  'a transparent zone replaces what was there': async () => {
    await mockGoogle(() => square('#00f', 0.4, 0.4));
    await useModel('gemini-nano-banana-3');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1000;
    canvas.getContext('2d').fillRect(0, 0, 1000, 1000);
    logo('black', canvas.toDataURL());
    await drag([0.2, 0.2], [0.8, 0.8]);
    const { modificationBox: box } = await generate('blue dot');
    await wait(700);
    const at = (u, v) => [(box.x + u * box.w) / 1000, (box.y + v * box.h) / 1000];
    const points = [at(0.5, 0.5), at(0.3, 0.5), at(0.1, 0.5), [0.05, 0.05]];
    const wanted = [[0, 0, 255, 255], [0, 0, 0, 0], [0, 0, 0, 127], [0, 0, 0, 255]];
    near(await exported(points), wanted, 3, 'export: full in the zone, half in the fade, nothing outside');
    near(await pixels(await until(() => shownImage().then(image => image.src.startsWith('blob:') && image), 'the preview'), points), wanted, 4, 'preview');
    $('[title^="Layer Mask (L)"]').click();
    const editor = await until(() => $('[data-tour=canvas] canvas'), 'the mask editor');
    await wait(700);
    const read = ([x, y]) => [...editor.getContext('2d').getImageData(Math.round(x * editor.width), Math.round(y * editor.height), 1, 1).data];
    near(points.map(read), wanted, 5, 'mask editor');
    // Editing the layer below keeps the zone on top of it.
    const list = $('[data-tour=mask-brush] select');
    list.value = node('black').id;
    list.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(200);
    if (!$('[data-tour=canvas] canvas')) $('[title^="Layer Mask (L)"]').click();
    await wait(900);
    const again = $('[data-tour=canvas] canvas');
    if (again) near(points.slice(0, 2).map(([x, y]) => [...again.getContext('2d').getImageData(Math.round(x * again.width), Math.round(y * again.height), 1, 1).data]), wanted.slice(0, 2), 5, 'with the layer below selected');
  },

  'a PSD looks the same in Photoshop': async () => {
    await mockGoogle(() => square('#00f', 0.4, 0.4));
    await useModel('gemini-nano-banana-3');
    logo('logo', square('#f00', 0, 0, 1));
    await drag([0.2, 0.2], [0.8, 0.8]);
    const { modificationBox: box } = await generate('blue dot');
    button('PSD').click();
    await until(() => button('Saved'), 'the PSD');
    const name = (await host('listFiles')).find(file => file.endsWith('.psd'));
    const bytes = Uint8Array.from(atob(await host('readFile', name)), letter => letter.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    let at = 26;
    for (let i = 0; i < 2; i += 1) at += 4 + view.getUint32(at);
    at += 8;
    const layers = Array.from({ length: view.getInt16(at) });
    at += 2;
    for (let i = 0; i < layers.length; i += 1) {
      const [top, left, bottom, right] = [0, 4, 8, 12].map(offset => view.getInt32(at + offset));
      const count = view.getUint16(at + 16);
      const channels = Array.from({ length: count }, (_, c) => ({ id: view.getInt16(at + 18 + c * 6), length: view.getUint32(at + 20 + c * 6) }));
      at += 18 + count * 6 + 12;
      at += 4 + view.getUint32(at);
      layers[i] = { top, left, width: right - left, height: bottom - top, channels };
    }
    for (const layer of layers) for (const channel of layer.channels) { channel.start = at + 2; at += channel.length; }
    // Lays the layers on top of each other, the way Photoshop does.
    const flatten = ([px, py]) => layers.reduce(([color, alpha], { top, left, width, height, channels }) => {
      const x = Math.round(px * 1000) - left;
      const y = Math.round(py * 1000) - top;
      if (x < 0 || y < 0 || x >= width || y >= height) return [color, alpha];
      const read = id => { const channel = channels.find(entry => entry.id === id); return channel ? bytes[channel.start + y * width + x] / 255 : 1; };
      const own = read(-1) * read(-2);
      const total = own + alpha * (1 - own);
      return [color.map((value, i) => total ? (read(i) * own + value * alpha * (1 - own)) / total : 0), total];
    }, [[0, 0, 0], 0]);
    const spots = [[0.5, 0.5], [0.3, 0.5], [0.1, 0.5]].map(([u, v]) => [(box.x + u * box.w) / 1000, (box.y + v * box.h) / 1000]).concat([[0.05, 0.05]]);
    const shown = spots.map(flatten).map(([color, alpha]) => [...color.map(value => value * alpha * 255), alpha * 255]);
    near(shown, [[0, 0, 255, 255], [0, 0, 0, 0], [127, 0, 0, 127], [255, 0, 0, 255]], 3, 'zone, hole, fade and outside');
  },
};
