import { $, $$, activePrompt, addImage, button, canvasImage, drag, equal, fill, host, key, mockGoogle, node, ok, picture, pixels, saved, shownImage, store, until, useModel, wait } from './helpers.js';

const panel = () => $('section[aria-label="Versions of this image"]');
const here = () => store().nodes.find(entry => entry.id === $('[aria-current=step]')?.dataset.stepId)?.prompt ?? null;
const release = () => key('a', { type: 'keyup' });
const projects = () => $('dialog[aria-labelledby=projects-title]');
const card = name => $$('[data-project-id]').find(entry => entry.textContent.includes(name));
async function openProjects() {
  $('header button[title=Projects]').click();
  await until(() => projects()?.open, 'the project list');
  await wait(100);
}

/** photo > v1, v2, v3 ; v2 > v2a > v2b */
async function branch() {
  const photo = addImage('photo');
  const ids = {};
  for (const name of ['v1', 'v2', 'v3']) {
    ids[name] = addImage(name, { parent: photo });
    await wait(3);
  }
  ids.v2a = addImage('v2a', { parent: ids.v2 });
  ids.v2b = addImage('v2b', { parent: ids.v2a });
  await wait(600);
  return { photo, ...ids };
}

export default {
  'holding A walks the branch and remembers the way down': async () => {
    const { photo } = await branch();
    await key('a');
    equal(here(), 'v2a', 'opens one step up');
    await key('ArrowUp');
    await key('ArrowUp');
    equal(here(), 'photo', 'top');
    await key(' ');
    equal([activePrompt(), panel()], ['photo', null], 'Space opens the version');
    await release();
    await key('a');
    equal(here(), 'v2', 'from the original, A opens the step last visited');
    await until(() => $('[data-tour=canvas] .z-10 img')?.naturalWidth, 'the preview');
    await key('ArrowDown');
    await key('ArrowDown');
    equal(here(), 'v2b', 'down');
    await key('ArrowUp');
    await key('ArrowUp');
    await key('ArrowRight');
    equal(here(), 'v3', 'variation');
    await release();
    equal([activePrompt(), panel()], ['photo', null], 'releasing A goes back');
    $('[data-tour=prompt]').focus();
    await key('a');
    equal(panel(), null, 'typing an a is not a shortcut');
    ok(photo, 'branch');
  },

  'the branch list never covers the image and stays still': async () => {
    const { v2b } = await branch();
    store().setActiveNode(v2b);
    const box = (await shownImage()).getBoundingClientRect();
    await key('a');
    for (let i = 1; i < 20; i += 1) {
      for (let j = 1; j < 20; j += 1) {
        const top = document.elementFromPoint(box.left + box.width * i / 20, box.top + box.height * j / 20);
        ok(top?.closest('[data-tour=canvas]'), `covered by ${top?.outerHTML.slice(0, 120)}`);
      }
    }
    const places = () => [...panel().querySelectorAll('li')].map(entry => entry.offsetTop);
    const before = places();
    await key('ArrowUp');
    equal(places(), before, 'positions');
    equal($$('[data-sub-images]').map(entry => entry.textContent), ['5', '0', '2', '0', '1', '0'], 'images below each version');
    const tile = $(`[data-step-id="${node('v3').id}"]`);
    tile.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    await wait(50);
    equal(here(), 'v2', 'a still pointer selects nothing');
    tile.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 3 }));
    await wait(50);
    equal(here(), 'v3', 'a real move does');
    tile.click();
    await wait(50);
    equal(activePrompt(), 'v3', 'a click opens');
  },

  'projects can be opened, renamed and deleted': [
    async () => {
      store().renameWorkspace(store().activeWorkspaceId, 'Alpha');
      addImage('alpha');
      for (const name of ['Beta', 'Gamma']) {
        await wait(5);
        store().createWorkspace(name);
        addImage(name.toLowerCase());
      }
      await saved();
    },
    async () => {
      await openProjects();
      equal($$('[data-project-id] img').map(image => image.naturalWidth > 0), [true, true, true], 'thumbnails');
      card('Beta').querySelector('[title=Rename]').click();
      await wait(60);
      await fill($('[aria-label="Project name"]'), 'Beta 2');
      await host('press', 'Enter');
      await until(() => card('Beta 2'), 'the new name');
      card('Beta 2').querySelector('[title=Delete]').click();
      await wait(60);
      ok(card('Beta 2'), 'a confirmation comes first');
      button('Delete', card('Beta 2')).click();
      await wait(100);
      equal(store().workspaces.map(entry => entry.name).sort(), ['Alpha', 'Gamma'], 'left');
      card('Alpha').querySelector('button').click();
      await until(() => !projects(), 'the list to close');
      equal([store().activeWorkspace.name, activePrompt()], ['Alpha', 'alpha'], 'opened');
      await shownImage();
      await saved();
    },
    async () => equal([store().activeWorkspace.name, store().workspaces.length], ['Alpha', 2], 'after a restart'),
  ],

  'masks can be painted and undone': async () => {
    const photo = addImage('photo');
    addImage('edit', { parent: photo, geminiResultBase64: picture(600, 600, '#00f', { detail: true }), modificationBox: { x: 300, y: 100, w: 600, h: 600, originalWidth: 1200, originalHeight: 800 } });
    await shownImage();
    await wait(400);
    $('[title^="Layer Mask (L)"]').click();
    await until(() => $('[data-tour=canvas] canvas'), 'the mask editor');
    await wait(300);
    const mask = () => node('edit').layerMask?.dataUrl;
    const stroke = async x => {
      const before = mask();
      await drag([x, 0.5], [x + 0.03, 0.5]);
      await until(() => mask() !== before, 'the stroke');
    };
    await stroke(0.4);
    const first = mask();
    await stroke(0.6);
    const second = mask();
    await key('z', { ctrlKey: true });
    await until(() => mask() === first, 'the undo');
    await key('y', { ctrlKey: true });
    await until(() => mask() === second, 'the redo');
    await key('z', { ctrlKey: true });
    await until(() => mask() === first, 'the second undo');
    button('Reset', $('[data-tour=mask-brush]')).click();
    await until(() => !mask(), 'the reset');
    await key('z', { ctrlKey: true });
    await until(() => mask() === first, 'the undo of a reset');
    await key('Z', { ctrlKey: true, shiftKey: true });
    await until(() => mask() !== first, 'Ctrl+Shift+Z');
    await key('z', { ctrlKey: true });
    await until(() => mask() === first, 'back to the first stroke');
    await stroke(0.5);
    ok($('[aria-label=Redo]').disabled, 'a new stroke ends the redo history');
  },

  'masks can be painted in Layer Mask Studio': async () => {
    const photo = addImage('photo');
    addImage('edit', { parent: photo, color: '#00f' });
    await wait(300);
    $('[title="Layer Mask Studio"]').click();
    const stage = await until(() => $('[data-tour=mask-studio] canvas'), 'the studio');
    await wait(600);
    const box = stage.getBoundingClientRect();
    const color = (x, y) => [...stage.getContext('2d').getImageData(Math.round(box.width * x), Math.round(box.height * y), 1, 1).data].slice(0, 3);
    equal(color(0.5, 0.5), [0, 0, 255], 'the layer');
    const send = (type, x) => stage.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: box.left + box.width * x, clientY: box.top + box.height * 0.5 }));
    stage.setPointerCapture = () => {};
    send('pointerdown', 0.48);
    send('pointermove', 0.52);
    send('pointerup', 0.52);
    await until(() => node('edit').layerMask, 'the mask');
    await wait(100);
    ok(color(0.5, 0.5)[2] < 60, 'the stroke hides the layer');
    equal(color(0.3, 0.3), [0, 0, 255], 'and only there');
  },

  'two versions can be compared with a sliding edge': async () => {
    const photo = addImage('photo', { color: '#f00' });
    const green = addImage('green', { parent: photo, color: '#0f0' });
    addImage('blue', { parent: green, color: '#00f' });
    await shownImage();
    const compare = $('[aria-label=Compare]');
    compare.click();
    const slider = await until(() => $('[aria-label="Comparison position"]'), 'the slider');
    const before = () => $('[data-tour=canvas] .checkerboard.pointer-events-none img');
    // The picture can be replaced by a sharper one while it is read.
    const color = () => before()?.src.startsWith('blob:') && pixels(before(), [[0.1, 0.1]]).then(([value]) => value.join(), () => '');
    await until(async () => await color() === '0,255,0,255', 'the step before');
    await fill(slider, 25);
    equal(before().parentElement.style.clipPath, 'inset(0px 75% 0px 0px)', 'the edge');
    $('#compare-options input[value=original]').click();
    await until(async () => await color() === '255,0,0,255', 'the original');
    slider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 500, clientY: 400 }));
    slider.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: 700, clientY: 600 }));
    slider.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 700, clientY: 600 }));
    await wait(50);
    ok(!$('[data-tour=canvas] .cursor-move'), 'sliding does not draw a zone');
    store().setActiveNode(photo);
    await wait(100);
    ok(compare.disabled && !$('[aria-label="Comparison position"]'), 'nothing to compare the original with');
  },

  'prompts from every project can be found, starred and reused': [
    async () => {
      const photo = addImage('photo');
      addImage('Warm evening light', { parent: photo });
      await wait(5);
      addImage('Remove the lamp', { parent: photo });
      store().createWorkspace('Another');
      const [open] = $$('[popovertarget=prompt-library]');
      const items = () => $$('#prompt-library li').map(entry => entry.textContent.trim());
      open.click();
      await wait(80);
      equal(items(), ['Remove the lamp', 'Warm evening light'], 'latest first, without imports');
      $$('#prompt-library [aria-label="Add to favorites"]')[1].click();
      await wait(40);
      equal(items(), ['Warm evening light', 'Remove the lamp'], 'favorites first');
      await fill($('#prompt-library input'), 'LAMP');
      equal(items(), ['Remove the lamp'], 'search');
      $('#prompt-library ul button').click();
      await wait(60);
      const field = $('[data-tour=prompt]');
      equal([field.value, $('#prompt-library').matches(':popover-open')], ['Remove the lamp', false], 'picked');
      await saved();
    },
    async () => {
      $('[popovertarget=prompt-library]').click();
      await wait(80);
      equal($$('#prompt-library li').map(entry => entry.textContent.trim())[0], 'Warm evening light', 'favorites are kept');
    },
  ],

  'the title bar tools work and stay off the image': async () => {
    await host('resize', 1440, 860);
    await mockGoogle();
    addImage('photo');
    await shownImage();
    const tools = $('#canvas-tools');
    const zoom = () => tools.querySelector('span').textContent.trim();
    button('+', tools).click();
    await wait(60);
    equal(zoom(), 'Zoom: 110%', 'zoom in');
    button('Reset', tools).click();
    await wait(60);
    equal(zoom(), 'Zoom: 100%', 'reset');
    const overlay = () => $('[data-tour=canvas] img[style*=opacity]');
    tools.querySelector('[aria-label="Pixel Density"]').click();
    await until(() => overlay()?.naturalWidth, 'the density overlay');
    tools.querySelector('[aria-label="Pixel Density options"]').click();
    await wait(150);
    ok($('#density-options').matches(':popover-open'), 'options');
    $('#density-options').hidePopover();
    await useModel('gemini-3.1-flash-lite-image');
    equal(tools.querySelector('[aria-label="Search Grounding"]'), null, 'no search for a model without it');
    ok(document.documentElement.scrollWidth <= innerWidth, 'the title bar fits');
    ok(canvasImage(), 'image');
  },

  'every tab opens on a branch': async () => {
    await branch();
    for (const [title, check] of [['Graph History', () => $$('main img').length], ['Tools & Layers', () => document.body.innerText.includes('Node Inspector')], ['Layer Mask Studio', () => $('[data-tour=mask-studio] canvas')], ['Settings', () => $('[data-tour=api-key]')], ['Generation', () => canvasImage()?.offsetParent]]) {
      $(`[title="${title}"]`).click();
      await until(check, title);
    }
  },
};
