// Browser side of SubmissionForm.astro. The component's script is emitted once
// per page however many forms it renders, so setUpSubmissionForms() walks
// every `<script type="application/json" data-form-config>` data block and
// sets up the form each one describes.
import { track } from '../analytics.ts';
import { element, type PageWindow } from '../dom.ts';
import { initDynamicArrayFields } from './dynamicArrayField.ts';
import { initFormTurnstile, TOKEN_FIELD } from './turnstileWidget.ts';
import { initPhotoField } from './photoField.ts';
import {
  applyFieldRules,
  applyPayloadRules,
  FORM_UNAVAILABLE_MESSAGE,
  formValues,
  OFFLINE_MESSAGE,
  rejectionMessage,
  UNEXPECTED_MESSAGE,
  UNREACHABLE_MESSAGE,
  VERIFICATION_BLOCKED_MESSAGE,
} from './submissionPayload.ts';
import type { FormConfigBlock } from '../../utils/form/formContract.ts';

// A failure with a message written for the person submitting. `discord`
// adds a link to the Discord server: for failures that trying again will
// not obviously fix.
class SubmissionError extends Error {
  readonly discord: boolean;
  constructor(message: string, discord = false) {
    super(message);
    this.discord = discord;
  }
}

// How long to wait for an answer before treating the service as unreachable:
// a backstop for a connection that stalls outright. It must outlast every
// answer that does come, or the visitor is told it failed while the service
// still opens the pull request, and a retry opens a duplicate. nginx gives
// the service up to 60s for /api/submit/build (30s elsewhere) and then
// answers 504 itself; the service makes several GitHub calls in a row, each
// allowed 15s; and the timer also runs while a build's photos, up to 13 MB,
// upload. Keep it well above nginx.conf's longest proxy_read_timeout.
export const SUBMIT_TIMEOUT_MS = 120_000;

async function send(win: PageWindow, url: string, payload: Record<string, unknown>): Promise<void> {
  let response: Response;
  const controller = new win.AbortController();
  // Rejects when the timer fires, even if a fetch were to ignore the abort.
  const timedOut = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason));
  });
  const timer = win.setTimeout(() => controller.abort(new Error('Submission timed out')), SUBMIT_TIMEOUT_MS);
  try {
    response = await Promise.race([
      win.fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }),
      timedOut,
    ]);
  } catch (cause) {
    // fetch rejects only when no response arrived at all, or the wait for
    // one ran out.
    console.error('Submission error:', cause);
    // Read again: the connection may have gone since the form checked.
    const offline = !win.navigator.onLine;
    throw new SubmissionError(offline ? OFFLINE_MESSAGE : UNREACHABLE_MESSAGE, !offline);
  } finally {
    win.clearTimeout(timer);
  }
  if (!response.ok) {
    const { message, discord } = await rejectionMessage(response);
    throw new SubmissionError(message, discord);
  }
}

// The nodes SubmissionForm renders around a form, by id. The build always
// renders them, so one missing is a broken template: throw.
function formNodes(win: PageWindow, id: string) {
  const doc = win.document;
  const form = doc.getElementById(id);
  const submitButton = doc.getElementById(`${id}-submit`);
  const submitText = doc.getElementById(`${id}-text`);
  const submitLoading = doc.getElementById(`${id}-loading`);
  const errorMessage = doc.getElementById(`${id}-error`);
  const successMessage = doc.getElementById(`${id}-success`);
  if (!(form instanceof win.HTMLFormElement)) throw new Error(`Submission form not found: ${id}`);
  if (!(submitButton instanceof win.HTMLButtonElement) || !submitText || !submitLoading || !errorMessage || !successMessage) {
    throw new Error(`Submission form elements missing for: ${id}`);
  }
  return { form, submitButton, submitText, submitLoading, errorMessage, successMessage };
}

// The error and success messages under a form. Focus goes to the message:
// it is announced, and a keyboard user carries on from where the problem is
// described rather than from wherever the browser left them.
function initMessages(win: PageWindow, errorMessage: HTMLElement, successMessage: HTMLElement, modal: HTMLElement | null, discordUrl: string) {
  const successText = successMessage.querySelector<HTMLElement>('[data-success-text]');
  const successClose = successMessage.querySelector<HTMLElement>('[data-success-close]');

  function clear() {
    errorMessage.classList.add('hidden');
    errorMessage.replaceChildren();
    successMessage.classList.add('hidden');
  }

  function error(message: string, { discord = false } = {}) {
    errorMessage.replaceChildren(message);
    if (discord && /^https:\/\//.test(discordUrl)) {
      const link = element('a', 'submission-form-error-link', 'tell us on Discord (opens in a new tab)', win.document);
      link.href = discordUrl;
      // A new tab, so following it does not throw away what was typed.
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      errorMessage.append(' If it keeps happening, ', link, '.');
    }
    errorMessage.classList.remove('hidden');
    successMessage.classList.add('hidden');
    errorMessage.focus();
  }

  // A form in a modal stays open, with a Close button beside the message,
  // so the confirmation is there for as long as it takes to read or to be
  // read out.
  function success(message: string) {
    if (successText) successText.textContent = message;
    successClose?.classList.toggle('hidden', !modal);
    successMessage.classList.remove('hidden');
    errorMessage.classList.add('hidden');
    successMessage.focus({ preventScroll: true });
    // Respect prefers-reduced-motion: jump instead of smooth-scrolling.
    const reduceMotion = win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    successMessage.scrollIntoView(reduceMotion ? { block: 'nearest' } : { behavior: 'smooth', block: 'nearest' });
  }

  if (modal) {
    // Through the modal's own close control, so Modal.astro's close handling
    // (including giving focus back to whatever opened it) runs.
    successClose?.addEventListener('click', () => {
      modal.querySelector<HTMLElement>('button[data-modal-close]')?.click();
    });
    // Modal.astro fires this each time the dialog opens: a message from the
    // last visit says nothing about this one.
    modal.addEventListener('modal:open', clear);
  }

  return { clear, error, success };
}

// Attaches one form's behaviour to its markup: an entry-point helper in the
// setUp* sense (README "Browser entry points"), not an init* widget factory.
function setUpForm(win: PageWindow, { config, submitUrl, turnstileSiteKey, turnstileAction, discordUrl }: FormConfigBlock) {
  const doc = win.document;
  const { form, submitButton, submitText, submitLoading, errorMessage, successMessage } = formNodes(win, config.id);

  const arrays = initDynamicArrayFields(win, form, config.fields, config.id);
  const photoFields = config.fields.filter((field) => field.type === 'photos').map((field) => initPhotoField(win, form, field, config.id));
  // After the steps that can throw, so a form that fails to set up does not
  // load the Cloudflare widget.
  const turnstile = initFormTurnstile(win, form, { siteKey: turnstileSiteKey, action: turnstileAction });
  const messages = initMessages(win, errorMessage, successMessage, form.closest<HTMLElement>('.modal'), discordUrl);
  const offlineNote = form.querySelector<HTMLElement>('[data-offline-note]');

  let submitting = false;
  // The submit button is marked unavailable, not disabled, while a
  // submission is in flight or the browser reports no connection. It keeps
  // focus and still takes a press; the submit handler decides what to do.
  function syncSubmitState() {
    const offline = win.navigator.onLine === false;
    if (offlineNote) offlineNote.hidden = !offline;
    if (submitting || offline) submitButton.setAttribute('aria-disabled', 'true');
    else submitButton.removeAttribute('aria-disabled');
    if (offline && offlineNote) submitButton.setAttribute('aria-describedby', offlineNote.id);
    else submitButton.removeAttribute('aria-describedby');
    submitText.classList.toggle('hidden', submitting);
    submitLoading.classList.toggle('hidden', !submitting);
  }
  win.addEventListener('online', () => {
    // "You appear to be offline" stops being true the moment this fires.
    if (errorMessage.textContent === OFFLINE_MESSAGE) {
      const hadFocus = doc.activeElement === errorMessage;
      messages.clear();
      if (hadFocus) submitButton.focus();
    }
    syncSubmitState();
  });
  win.addEventListener('offline', syncSubmitState);
  syncSubmitState();

  // The values to send. Throws a SubmissionError saying why the form is not ready.
  function collect(formData: FormData): Record<string, unknown> {
    // The service expects the Turnstile token as `turnstileToken`, never
    // under Cloudflare's input name or as a content field.
    const token = String(formData.get(TOKEN_FIELD) ?? '');
    formData.delete(TOKEN_FIELD);
    if (turnstile) {
      turnstile.mount();
      // A check that cannot load will not finish however long they wait.
      if (!token && turnstile.failed()) throw new SubmissionError(VERIFICATION_BLOCKED_MESSAGE, true);
      if (!token) throw new SubmissionError('Please wait for the verification check to finish, then try again.');
    }

    const data = applyFieldRules({ ...formValues(formData.entries(), config.fields), ...arrays.collect() }, config.fields);

    const photoProblem = photoFields.map((field) => field.problem()).find(Boolean);
    if (photoProblem) throw new SubmissionError(photoProblem);
    for (const field of photoFields) data[field.name] = field.collect();

    const payload = applyPayloadRules(data, config.payloadRules);
    if (token) payload.turnstileToken = token;
    return payload;
  }

  // A SubmissionError says what went wrong; anything else is a bug here.
  function showFailure(error: unknown) {
    if (error instanceof SubmissionError) {
      messages.error(error.message, { discord: error.discord });
    } else {
      console.error('Submission error:', error);
      messages.error(UNEXPECTED_MESSAGE, { discord: true });
    }
  }

  function resetForm() {
    form.reset();
    photoFields.forEach((field) => field.reset());
    arrays.reset();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // The button stays focusable while a submission is in flight, so a
    // second press (or Enter in a field) has to be ignored here.
    if (submitting) return;

    messages.clear();
    if (win.navigator.onLine === false) {
      messages.error(OFFLINE_MESSAGE);
      return;
    }
    // Outside the try below: a form that is not ready was never sent, so its
    // Turnstile check (perhaps still running) must not be reset.
    let payload: Record<string, unknown>;
    try {
      payload = collect(new win.FormData(form));
    } catch (error) {
      showFailure(error);
      return;
    }

    submitting = true;
    syncSubmitState();
    try {
      await send(win, submitUrl, payload);
      track(win, 'form-submit', { form: config.id });
      resetForm();
      messages.success(config.successMessage);
    } catch (error) {
      showFailure(error);
    } finally {
      turnstile?.reset();
      submitting = false;
      syncSubmitState();
    }
  });
}

/**
 * Stop a form that failed to set up from sending. As built it is a plain
 * `<form method="post">` with no action, so without a submit handler the
 * browser would post every field, email included, to the static page and
 * lose what was typed. Its button is disabled and its error box says why.
 */
function shutForm(win: PageWindow, id: string): void {
  const doc = win.document;
  doc.getElementById(id)?.addEventListener('submit', (event) => event.preventDefault());
  const button = doc.getElementById(`${id}-submit`);
  if (button instanceof win.HTMLButtonElement) button.disabled = true;
  const errorMessage = doc.getElementById(`${id}-error`);
  if (errorMessage) {
    errorMessage.textContent = FORM_UNAVAILABLE_MESSAGE;
    errorMessage.classList.remove('hidden');
  }
}

/**
 * Set up every submission form on the page from its JSON data block. A form
 * whose config or markup is broken is logged and shut; the others still work.
 */
export function setUpSubmissionForms({ win = window }: { win?: PageWindow } = {}): void {
  win.document.querySelectorAll('script[type="application/json"][data-form-config]').forEach((node) => {
    // Written by the build (SubmissionForm.astro), which fills in every field.
    let block: FormConfigBlock;
    try {
      block = JSON.parse(node.textContent ?? '');
    } catch (error) {
      const id = node.getAttribute('data-form-id');
      console.error('Invalid submission form config', id, error);
      if (id) shutForm(win, id);
      return;
    }
    try {
      setUpForm(win, block);
    } catch (error) {
      console.error('Submission form not set up', node.getAttribute('data-form-id'), error);
      shutForm(win, block.config.id);
    }
  });
}
