// Client side of a `photos` field in SubmissionForm.astro.
//
// Each chosen file is drawn to a canvas, scaled down and re-encoded as a JPEG
// before it goes anywhere. That keeps uploads small, turns whatever the phone
// produced into a format the site serves, and - because a canvas holds only
// pixels - drops the EXIF block, GPS position included, before the photo leaves
// the device. The submissions service strips metadata again on its side; it is
// the trust boundary, this is a courtesy. The thumbnails shown in the list are
// the re-encoded photos, so what people see is what gets sent.
import { CONTROL_CLASS } from '../../utils/formContract.ts';

// Longest edge of an uploaded photo, in pixels.
const MAX_EDGE = 1600;
// Keep in step with the `photos` field's maxBytes in SPECS, services/submissions/specs.mjs
// (test/site/photo-field.test.mjs checks the two).
export const MAX_BYTES = 1.5 * 1024 * 1024;
// Tried in order until the encoded photo fits MAX_BYTES.
const JPEG_QUALITIES = [0.85, 0.7, 0.55];
const ALT_MAX = 160;

export interface PhotoPayload {
  /** Base64 JPEG, no data: prefix. */
  data: string;
  alt?: string;
}

export interface PhotoField {
  name: string;
  /** A message to show instead of submitting, or null when ready. */
  problem(): string | null;
  collect(): PhotoPayload[];
  reset(): void;
}

interface Photo {
  dataUrl: string;
  alt: string;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(blob);
  });
}

type Decoded = { source: CanvasImageSource; width: number; height: number; release: () => void };

// Both paths apply the EXIF orientation, so the canvas gets upright pixels.
async function decode(file: File): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Fall through: some browsers reject the options bag or the file type.
    }
  }
  // A data: URL rather than a blob: URL, which the site's CSP does not allow.
  const image = new Image();
  image.src = await readAsDataUrl(file);
  await image.decode();
  return { source: image, width: image.naturalWidth, height: image.naturalHeight, release: () => {} };
}

// The one failure that is not about the file's format: a photo so detailed
// that even the lowest quality tried does not fit MAX_BYTES.
class TooLargeError extends Error {}

/** `file` scaled to fit MAX_EDGE and re-encoded as a JPEG data URL under MAX_BYTES. */
async function downscaleToJpeg(file: File): Promise<string> {
  const { source, width, height, release } = await decode(file);
  try {
    if (!width || !height) throw new Error('empty image');
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    // JPEG has no transparency; without this, clear areas come out black.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    for (const quality of JPEG_QUALITIES) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64Length = dataUrl.length - dataUrl.indexOf(',') - 1;
      if (dataUrl.startsWith('data:image/jpeg') && (base64Length * 3) / 4 <= MAX_BYTES) return dataUrl;
    }
    throw new TooLargeError('too large');
  } finally {
    release();
  }
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function initPhotoField(root: HTMLElement, idPrefix: string): PhotoField | null {
  const name = root.dataset.photoField ?? '';
  const input = root.querySelector<HTMLInputElement>('input[type="file"]');
  const list = root.querySelector<HTMLElement>('[data-photo-list]');
  const status = root.querySelector<HTMLElement>('[data-photo-status]');
  if (!name || !input || !list || !status) return null;
  // Typed again so the functions below see them as found.
  const fileInput: HTMLInputElement = input;
  const photoList: HTMLElement = list;
  const statusLine: HTMLElement = status;

  const max = Number(root.dataset.max) || 6;
  const required = root.dataset.required !== undefined;
  const photos: Photo[] = [];
  let preparing = 0;

  function button(label: string, className: string, onClick: () => void): HTMLButtonElement {
    const node = element('button', `text-xs font-medium ${className}`);
    node.type = 'button';
    node.textContent = label;
    node.addEventListener('click', onClick);
    return node;
  }

  function thumbnail(photo: Photo): HTMLImageElement {
    const thumb = element('img', 'w-20 h-20 object-cover rounded shrink-0 bg-neutral-200');
    thumb.src = photo.dataUrl;
    thumb.alt = '';
    return thumb;
  }

  // The box for what the photo shows: sent as its alt text.
  function description(photo: Photo, index: number): HTMLElement[] {
    const id = `${idPrefix}-${name}-${index}-alt`;
    const label = element('label', 'block text-xs font-medium text-neutral-700 mb-1');
    label.htmlFor = id;
    label.textContent = index === 0 ? 'Photo 1 (cover): what does it show?' : `Photo ${index + 1}: what does it show?`;

    const box = element('input', CONTROL_CLASS);
    box.type = 'text';
    box.id = id;
    box.value = photo.alt;
    box.maxLength = ALT_MAX;
    box.placeholder = 'e.g., Solar node on a fence post (optional)';
    box.addEventListener('input', () => {
      photo.alt = box.value;
    });
    return [label, box];
  }

  function actions(index: number): HTMLElement {
    const row = element('div', 'flex gap-4 mt-2');
    if (index > 0) {
      row.append(
        button('Make cover', 'text-primary-600 hover:text-primary-700', () => {
          photos.unshift(...photos.splice(index, 1));
          render();
        })
      );
    }
    const remove = button('Remove', 'text-red-600 hover:text-red-700', () => {
      photos.splice(index, 1);
      statusLine.textContent = '';
      render();
    });
    remove.setAttribute('aria-label', `Remove photo ${index + 1}`);
    row.append(remove);
    return row;
  }

  function listItem(photo: Photo, index: number): HTMLLIElement {
    const item = element('li', 'flex items-start gap-3 bg-neutral-50 border border-neutral-200 rounded-md p-2');
    const body = element('div', 'flex-grow min-w-0');
    body.append(...description(photo, index), actions(index));
    item.append(thumbnail(photo), body);
    return item;
  }

  function render() {
    photoList.replaceChildren(...photos.map(listItem));
    // Also while a batch is being prepared: a second pick would count its room
    // before the first batch had landed, and both would fit.
    fileInput.disabled = preparing > 0 || photos.length >= max;
    // The input is emptied after every pick, so on its own `required` would
    // never be satisfied. It is required only until a photo is held.
    fileInput.required = required && photos.length === 0;
  }

  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = ''; // so choosing the same file again fires `change`
    if (!files.length) return;

    const room = max - photos.length;
    const accepted = files.slice(0, room);
    const problems: string[] = [];
    if (files.length > room) problems.push(`Only ${max} photos fit; the rest were left out.`);

    preparing += 1;
    render();
    statusLine.textContent = accepted.length === 1 ? 'Preparing photo...' : `Preparing ${accepted.length} photos...`;
    try {
      for (const file of accepted) {
        try {
          photos.push({ dataUrl: await downscaleToJpeg(file), alt: '' });
        } catch (error) {
          console.error('Could not prepare photo', file.name, error);
          problems.push(
            error instanceof TooLargeError
              ? `"${file.name}" is still too large to send after resizing. Try a different photo.`
              : `Could not use "${file.name}". Try a JPEG, PNG or WebP photo.`
          );
        }
        render();
      }
    } finally {
      preparing -= 1;
      statusLine.textContent = problems.join(' ');
      render();
    }
  });

  return {
    name,
    problem() {
      if (preparing > 0) return 'Your photos are still being prepared. Give it a moment, then try again.';
      if (required && photos.length === 0) return 'Add at least one photo.';
      return null;
    },
    collect() {
      return photos.map((photo) => {
        const alt = photo.alt.trim();
        return { data: photo.dataUrl.slice(photo.dataUrl.indexOf(',') + 1), ...(alt ? { alt } : {}) };
      });
    },
    reset() {
      photos.length = 0;
      statusLine.textContent = '';
      render();
    },
  };
}
