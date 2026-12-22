// The photo picker in the submission form (src/client/form/photoField.ts),
// run against a fake DOM, canvas and image decoder: what the form is handed
// to send, and when it is told to wait.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, h, setGlobals } from './support/fake-dom.mjs';
import { SPECS } from '../../services/submissions/specs.mjs';

const { initPhotoField, MAX_BYTES } = await import('../../src/client/form/photoField.ts');

/** A stand-in for a File: only what the fake decoder below reads. */
const file = (name, { width = 4000, height = 3000, bytes = 200_000, broken = false } = {}) => ({ name, width, height, bytes, broken });

/**
 * The picker's markup plus the browser pieces it draws with. A "photo" is
 * encoded as a JPEG data URL whose length follows the file's `bytes` scaled
 * by the quality asked for, so a test can make a photo too large. Decoding
 * waits for `held`, when given, so a test can act while photos are prepared.
 */
function picker(t, { name = 'photos', max, required = false, decoder = 'bitmap', held = Promise.resolve() } = {}) {
  const document = new FakeDocument();
  const canvases = [];
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    const element = createElement(tag);
    if (tag === 'canvas') {
      canvases.push(element);
      element.qualities = [];
      element.getContext = () => ({
        fillRect() {},
        drawImage(source) {
          element.drawn = source;
        },
      });
      element.toDataURL = (type, quality) => {
        element.qualities.push(quality);
        return `data:${type};base64,${'A'.repeat(Math.ceil((element.drawn.file.bytes * quality * 4) / 3))}`;
      };
    }
    return element;
  };

  const input = h(document, 'input', { type: 'file' });
  const list = h(document, 'ul', { 'data-photo-list': true });
  const status = h(document, 'p', { 'data-photo-status': true });
  const root = h(document, 'div', { 'data-photo-field': name }, input, list, status);
  const form = h(document, 'form', {}, root);
  document.body.append(form);

  const closed = [];
  setGlobals(t, { console: { ...console, error() {} } });
  // The picker reaches the page only through the window it is handed.
  const win = {
    document,
    createImageBitmap:
      decoder === 'bitmap'
        ? async (source, options) => {
            // A slow phone: decoding waits until the test lets it finish.
            await held;
            if (source.broken) throw new Error('not an image');
            assert.deepEqual(options, { imageOrientation: 'from-image' }, 'the photo is turned upright');
            return { file: source, width: source.width, height: source.height, close: () => closed.push(source.name) };
          }
        : undefined,
    FileReader: class {
      readAsDataURL(source) {
        this.result = `data:image/jpeg;base64,${source.name}`;
        queueMicrotask(() => this.onload());
      }
    },
    Image: class {
      async decode() {
        // The picker read the file into a data: URL; find the file again by name.
        this.file = [...(input.picked ?? [])].find((candidate) => this.src.endsWith(candidate.name));
        if (!this.file || this.file.broken) throw new Error('not an image');
        this.naturalWidth = this.file.width;
        this.naturalHeight = this.file.height;
      }
    },
  };
  const field = { name, label: 'Photos', type: 'photos', ...(max === undefined ? {} : { max }), required };
  /** Set up the picker, as setUpForm does for each photos field in the config. */
  const init = () => initPhotoField(win, form, field, 'build-form');

  /** Choose files, as the browser's file dialog would, and wait for them to be prepared. */
  const choose = (...files) => {
    input.files = files;
    input.picked = files;
    return input.dispatch('change');
  };
  const button = (label) => list.querySelectorAll('button').filter((node) => node.textContent === label);
  return { win, form, root, input, list, status, canvases, closed, choose, button, init };
}

test('should refuse to start without the markup it needs', (t) => {
  const { win, form, input } = picker(t);
  const field = { name: 'photos', label: 'Photos', type: 'photos' };
  assert.throws(() => initPhotoField(win, form, { ...field, name: 'other' }, 'build-form'), /Photo field markup incomplete: build-form other/, 'no picker rendered for the field');
  input.remove();
  assert.throws(() => initPhotoField(win, form, field, 'build-form'), /Photo field markup incomplete: build-form photos/, 'a picker without its file input');
});

test('should hand the form each photo as base64 JPEG without the data: prefix', async (t) => {
  const ui = picker(t);
  const field = ui.init();
  assert.equal(field.name, 'photos');
  assert.deepEqual(field.collect(), []);

  await ui.choose(file('fence.jpg', { bytes: 300 }), file('mast.png', { bytes: 600 }));
  const photos = field.collect();
  assert.equal(photos.length, 2);
  for (const photo of photos) {
    assert.match(photo.data, /^[A-Za-z0-9+/=]+$/);
    assert.ok(!('alt' in photo), 'no description was typed');
  }
  assert.ok(photos[1].data.length > photos[0].data.length, 'in the order they were chosen');
  assert.equal(ui.input.value, '', 'so choosing the same file again is noticed');
  assert.deepEqual(ui.closed, ['fence.jpg', 'mast.png'], 'the decoded bitmaps are released');
});

test('should scale a large photo down to 1600 pixels on its longest edge and leave a small one alone', async (t) => {
  const ui = picker(t);
  ui.init();
  await ui.choose(file('wide.jpg', { width: 4000, height: 3000 }), file('tall.jpg', { width: 1000, height: 4000 }), file('small.jpg', { width: 800, height: 600 }), file('sliver.jpg', { width: 16000, height: 2 }));
  assert.deepEqual(ui.canvases.map((canvas) => [canvas.width, canvas.height]), [[1600, 1200], [400, 1600], [800, 600], [1600, 1]]);
});

test('should send the description typed for a photo, trimmed, and only when there is one', async (t) => {
  const ui = picker(t);
  const field = ui.init();
  await ui.choose(file('a.jpg'), file('b.jpg'));
  const [first, second] = ui.list.querySelectorAll('input');
  first.value = '  Solar node on a fence post ';
  await first.dispatch('input');
  second.value = '   ';
  await second.dispatch('input');
  const photos = field.collect();
  assert.equal(photos[0].alt, 'Solar node on a fence post');
  assert.ok(!('alt' in photos[1]));
  // Each description box has a label that points at it.
  const labels = ui.list.querySelectorAll('label');
  assert.deepEqual(labels.map((label) => label.htmlFor), [first.id, second.id]);
  assert.notEqual(first.id, second.id);
});

test('should try a lower quality before giving up on a photo that encodes too large', async (t) => {
  const ui = picker(t);
  const field = ui.init();
  // Fits at the second quality tried, but not at the first.
  await ui.choose(file('big.jpg', { bytes: MAX_BYTES / 0.8 }));
  assert.equal(field.collect().length, 1);
  assert.equal(ui.canvases[0].qualities.length, 2);
  assert.ok(ui.canvases[0].qualities[1] < ui.canvases[0].qualities[0]);
  assert.ok((field.collect()[0].data.length * 3) / 4 <= MAX_BYTES);

  await ui.choose(file('huge.jpg', { bytes: MAX_BYTES * 10 }));
  assert.equal(field.collect().length, 1, 'a photo that never fits is left out');
  assert.match(ui.status.textContent, /huge\.jpg/, 'and the visitor is told which one');
  assert.match(ui.status.textContent, /too large/, 'and why');
  assert.doesNotMatch(ui.status.textContent, /JPEG, PNG or WebP/, 'it is not a format problem');
  assert.deepEqual(ui.closed, ['big.jpg', 'huge.jpg']);
});

test('should leave out a file that is not an image and keep the rest', async (t) => {
  const ui = picker(t);
  const field = ui.init();
  await ui.choose(file('a.jpg'), file('notes.pdf', { broken: true }), file('b.jpg'), file('empty.jpg', { width: 0, height: 0 }));
  assert.equal(field.collect().length, 2);
  assert.match(ui.status.textContent, /notes\.pdf/);
  assert.match(ui.status.textContent, /empty\.jpg/);
  assert.match(ui.status.textContent, /JPEG, PNG or WebP/, 'the visitor is told which formats work');
  assert.equal(field.problem(), null, 'the form can still be sent with the photos that worked');
});

test('should decode through an <img> where createImageBitmap is missing', async (t) => {
  const ui = picker(t, { decoder: 'image' });
  const field = ui.init();
  await ui.choose(file('old-browser.jpg', { width: 3200, height: 1600 }), file('bad.heic', { broken: true }));
  assert.equal(field.collect().length, 1);
  assert.deepEqual([ui.canvases[0].width, ui.canvases[0].height], [1600, 800]);
  assert.match(ui.canvases[0].drawn.src, /^data:/, 'a data: URL, which the content security policy allows');
});

test('should hold no more photos than the field allows', async (t) => {
  const ui = picker(t, { max: 3 });
  const field = ui.init();
  await ui.choose(file('1.jpg'), file('2.jpg'));
  assert.equal(ui.input.disabled, false);
  await ui.choose(file('3.jpg'), file('4.jpg'), file('5.jpg'));
  assert.equal(field.collect().length, 3);
  assert.equal(ui.canvases.length, 3, 'the extra photos are not even prepared');
  assert.ok(ui.status.textContent.length > 0, 'the visitor is told some were left out');
  assert.equal(ui.input.disabled, true);

  // Six by default.
  const six = picker(t);
  const sixField = six.init();
  await six.choose(...Array.from({ length: 8 }, (_, index) => file(`${index}.jpg`)));
  assert.equal(sixField.collect().length, 6);
});

test('should say why the form cannot be sent yet: photos required, or still being prepared', async (t) => {
  const ui = picker(t, { required: true });
  const field = ui.init();
  assert.equal(typeof field.problem(), 'string');
  assert.ok(field.problem().length > 0);

  const preparing = ui.choose(file('a.jpg'));
  assert.equal(typeof field.problem(), 'string', 'a photo is still being prepared');
  assert.equal(ui.input.disabled, true, 'a second pick waits for the first');
  await preparing;
  assert.equal(field.problem(), null);
  assert.equal(ui.input.disabled, false);

  const optional = picker(t);
  assert.equal(optional.init().problem(), null, 'an optional field with no photos is fine');
});

test('should require the file input only until a photo is held', async (t) => {
  const ui = picker(t, { required: true });
  const field = ui.init();
  await ui.choose(file('a.jpg'));
  assert.equal(ui.input.required, false, 'the input is emptied after each pick, so it must not block the form');
  field.reset();
  assert.equal(ui.input.required, true);
  assert.deepEqual(field.collect(), []);
  assert.equal(ui.status.textContent, '');
  assert.deepEqual(ui.list.children, []);
});

test('should let the visitor remove a photo or make another one the cover', async (t) => {
  const ui = picker(t);
  const field = ui.init();
  await ui.choose(file('a.jpg', { bytes: 300 }), file('b.jpg', { bytes: 600 }), file('c.jpg', { bytes: 900 }));
  const [a, b, c] = field.collect().map((photo) => photo.data);
  assert.equal(ui.list.children.length, 3);
  assert.equal(ui.button('Make cover').length, 2, 'the first photo is already the cover');

  await ui.button('Make cover')[1].click();
  assert.deepEqual(field.collect().map((photo) => photo.data), [c, a, b]);

  await ui.button('Remove')[1].click();
  assert.deepEqual(field.collect().map((photo) => photo.data), [c, b]);
  assert.equal(ui.list.children.length, 2);
  // The thumbnails are the photos that will be sent, not the originals.
  assert.deepEqual(ui.list.querySelectorAll('img').map((image) => image.src.slice(image.src.indexOf(',') + 1)), [c, b]);
});

test('should shrink photos to the size limit the submissions service enforces', () => {
  // The site cannot import services/submissions/specs.mjs (see "Code shared
  // with the services" in the README), so photoField.ts keeps a copy.
  const limits = Object.values(SPECS).flatMap((spec) =>
    Object.values(spec.fields ?? {})
      .filter((field) => field.type === 'photos')
      .map((field) => field.maxBytes)
  );
  assert.ok(limits.length > 0);
  for (const limit of limits) assert.equal(MAX_BYTES, limit);
});

test('should not refill the list with photos still being prepared when the form is reset', async (t) => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const ui = picker(t, { held });
  const field = ui.init();
  const preparing = ui.choose(file('a.jpg'), file('b.jpg'));
  assert.equal(typeof field.problem(), 'string', 'still being prepared');
  field.reset();
  assert.equal(field.problem(), null, 'the reset form is ready again');
  assert.equal(ui.input.disabled, false, 'and takes a new pick');

  release();
  await preparing;
  assert.deepEqual(field.collect(), [], 'the cancelled photos are dropped');
  assert.deepEqual(ui.list.children, []);
  assert.equal(ui.status.textContent, '');
  assert.equal(field.problem(), null);

  // A pick after the reset still works.
  await ui.choose(file('c.jpg'));
  assert.equal(field.collect().length, 1);
});
