import { useAppStore } from '/src/stores/appStore.ts';

export const host = (name, ...args) => window.testHost.call(name, ...args);
export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
export const $ = selector => document.querySelector(selector);
export const $$ = selector => [...document.querySelectorAll(selector)];
export const store = () => useAppStore();
/** Saves are debounced by 500 ms. */
export const saved = () => wait(1500);

export async function until(check, what = 'condition', timeout = 15_000) {
  const start = performance.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (performance.now() - start > timeout) throw new Error(`Never happened: ${what}`);
    await wait(15);
  }
}

export function equal(actual, expected, label = 'value') {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (a !== b) throw new Error(`${label}\n  expected ${b?.slice(0, 600)}\n  got      ${a?.slice(0, 600)}`);
}
export function ok(value, label) {
  if (!value) throw new Error(label);
}
export function near(actual, expected, tolerance, label) {
  const values = [actual].flat(9);
  const wanted = [expected].flat(9);
  if (values.length !== wanted.length || values.some((value, i) => Math.abs(value - wanted[i]) > tolerance)) {
    throw new Error(`${label}\n  expected ${JSON.stringify(expected)} (±${tolerance})\n  got      ${JSON.stringify(actual)}`);
  }
}

/** A data URL. `detail` adds noise, so the file is heavy enough to be stored apart from the metadata. */
export function picture(width, height, color, { detail = false, type = 'image/png' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  if (color !== 'transparent') ctx.fillRect(0, 0, width, height);
  if (detail) {
    const side = Math.min(220, width >> 2, height >> 2);
    const noise = ctx.createImageData(side, side);
    for (let i = 0; i < noise.data.length; i += 1) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
    ctx.putImageData(noise, width - side, height - side);
  }
  const url = canvas.toDataURL(type);
  canvas.width = 0;
  return url;
}

export async function pixels(source, points) {
  const image = source instanceof HTMLImageElement ? source : new Image();
  if (typeof source === 'string') image.src = source;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return points.map(([x, y]) => [...ctx.getImageData(Math.round(x * (canvas.width - 1)), Math.round(y * (canvas.height - 1)), 1, 1).data]);
}
export async function sizeOf(source) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return [image.naturalWidth, image.naturalHeight];
}

/** Adds a node directly, as an import (no parent) or as a finished generation. */
export function addImage(prompt, { parent = null, width = 1200, height = 800, color = '#a33', ...extra } = {}) {
  return store().addNode({
    parentId: parent, prompt, model: parent ? 'test-model' : 'Local', createdAt: Date.now(),
    blobBase64: picture(width, height, color, { detail: true }),
    finalResultThumbnailBase64: picture(Math.round(width / 10), Math.round(height / 10), color),
    finalImageSize: { width, height }, generatedImageSize: { width, height }, ...extra,
  });
}
export const node = prompt => store().nodes.find(entry => entry.prompt === prompt);
export const activePrompt = () => store().nodes.find(entry => entry.id === store().activeNodeId)?.prompt ?? null;

export const button = (text, root = document) => [...root.querySelectorAll('button')].find(entry => entry.textContent.trim() === text && entry.checkVisibility());
export async function fill(element, value) {
  element.value = value;
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(40);
}
export async function key(name, { type = 'keydown', ...init } = {}) {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: name, code: name === ' ' ? 'Space' : undefined, bubbles: true, cancelable: true, ...init }));
  await wait(70);
}

export const canvasImage = () => $('[data-tour=canvas] img.object-fill');
export const shownImage = () => until(() => canvasImage()?.naturalWidth && canvasImage(), 'the image on the canvas');
/** Drags on the image. Coordinates are fractions of the image. */
export async function drag(...points) {
  const image = $('[data-tour=canvas] canvas') ?? await shownImage();
  const stage = image.closest('[data-tour=canvas]');
  const box = image.getBoundingClientRect();
  const send = (type, [x, y]) => stage.dispatchEvent(new MouseEvent(type, { bubbles: true, buttons: 1, clientX: box.left + x * box.width, clientY: box.top + y * box.height }));
  send('mousedown', points[0]);
  for (const point of points.slice(1)) send('mousemove', point);
  send('mouseup', points[points.length - 1]);
  await wait(150);
}

/** Replaces Google. Returns the requests received. `reply` gets each one and may return an image, or an error status. */
export async function mockGoogle(reply = () => picture(300, 200, '#00f')) {
  const requests = [];
  const real = window.fetch;
  window.fetch = async (url, options) => {
    const address = String(url?.url ?? url);
    if (!address.includes('googleapis.com')) return real(url, options);
    if (!address.includes('generateContent')) return Response.json({ models: [] });
    const body = JSON.parse(options.body);
    const parts = body.contents[0].parts;
    const request = {
      model: address.match(/models\/([^:]+)/)[1],
      prompt: parts.find(part => part.text)?.text ?? null,
      images: parts.filter(part => part.inlineData).map(part => part.inlineData),
      config: body.generationConfig,
      bytes: options.body.length,
    };
    requests.push(request);
    const answer = await reply(request, requests.length);
    if (typeof answer === 'number') return Response.json({ error: { code: answer, message: 'Deadline expired' } }, { status: answer });
    const [head, data] = answer.split(',');
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: head.slice(5, head.indexOf(';')), data } }] } }] });
  };
  store().setApiKey('test');
  await wait(700);
  return requests;
}
/** Clicks Generate Art, accepts the size warning if there is one, and waits for the end. */
export async function generate(prompt) {
  const start = $('[data-tour=generate]');
  if (prompt !== undefined) await fill($('[data-tour=prompt]'), prompt);
  start.click();
  await wait(60);
  const warning = $('dialog[aria-labelledby=reduction-title]');
  await until(() => warning.open || !start.disabled, 'the end of the generation', 40_000);
  if (warning.open) {
    button('Reduce and generate', warning).click();
    await until(() => !start.disabled, 'the end of the generation', 40_000);
  }
  await wait(250);
  return store().nodes[store().nodes.length - 1];
}
export const useModel = id => fill($('#image-model'), id);

/** The bytes behind an image field, as a data URL. */
export async function sourceOf(value) {
  const { readDataUrl } = await import('/src/services/blobStore.ts');
  return readDataUrl(value);
}

/** Ids of the images on disk. */
export const storedBlobs = () => new Promise((resolve, reject) => {
  const open = indexedDB.open('boldbrush-blobs');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const keys = open.result.transaction('blobs').objectStore('blobs').getAllKeys();
    keys.onsuccess = () => { open.result.close(); resolve(keys.result); };
  };
});

/** Everything that must survive a restart, with images read back from storage. */
export async function snapshot() {
  const digest = async source => {
    if (!source) return null;
    const text = await sourceOf(source);
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash, 31) + text.charCodeAt(i) | 0;
    return `${hash}:${text.length}`;
  };
  const { nodes, referenceImages, activeWorkspace, activeNodeId } = store();
  return {
    project: activeWorkspace?.name, active: activeNodeId,
    references: await Promise.all(referenceImages.map(async ref => [ref.kind, await digest(ref.dataUrl), ref.crop ?? null])),
    nodes: await Promise.all(nodes.map(async entry => [
      entry.id, entry.parentId, entry.prompt, entry.modificationBox ?? null, entry.settings ?? null,
      await digest(entry.blobBase64), await digest(entry.geminiResultBase64), await digest(entry.layerMask?.dataUrl),
      await Promise.all(entry.referenceSnapshots.map(async ref => [ref.kind, await digest(ref.dataUrl), ref.crop ?? null])),
    ])),
  };
}

export async function runStep(file, name, index, previous) {
  const step = [(await import(`/tests/${file}`)).default[name]].flat()[index];
  await until(() => store().isHydrated, 'the app to start');
  await wait(250);
  const errors = [];
  const report = console.error;
  console.error = (...args) => { errors.push(args.map(String).join(' ')); report(...args); };
  const result = await step(previous);
  const unexpected = errors.find(text => /Failed to save|Unable to open/.test(text));
  if (unexpected) throw new Error(unexpected);
  return JSON.stringify(result ?? null);
}
