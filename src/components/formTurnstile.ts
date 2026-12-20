// The Cloudflare Turnstile check on a SubmissionForm.astro form.
//
// Turnstile is loaded and rendered lazily, the first time someone opens or
// touches the form: a page view alone never contacts Cloudflare. The script is
// loaded with ?render=explicit (src/utils/turnstileClient.mjs), so nothing
// renders until mount() below asks for it.
import { loadTurnstile } from '../utils/turnstileClient.mjs';

// The subset of the Turnstile client API this form uses.
// https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
type TurnstileApi = {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined;
  reset: (widgetId?: string) => void;
};
const getTurnstileApi = (): TurnstileApi | undefined => (window as { turnstile?: TurnstileApi }).turnstile;

/** The hidden input Turnstile writes its token into. */
export const TOKEN_FIELD = 'cf-turnstile-response';

export interface FormTurnstile {
  /** Load and render the widget, if that has not happened yet. */
  mount(): void;
  /** Tokens are single use: call after every attempt, successful or not. */
  reset(): void;
}

/**
 * Set up the widget in `form`'s `[data-turnstile]` slot. Returns null when the
 * form has no slot, which is a form that is sent without a check.
 */
export function initFormTurnstile(form: HTMLFormElement, options: { siteKey: string; action: string }): FormTurnstile | null {
  const found = form.querySelector<HTMLElement>('[data-turnstile]');
  if (!found) return null;
  const slot: HTMLElement = found;
  let widgetId: string | undefined;

  function render() {
    const api = getTurnstileApi();
    if (widgetId !== undefined || !api) return;
    widgetId = api.render(slot, {
      sitekey: options.siteKey,
      action: options.action,
      size: 'flexible',
      // Light or dark with the visitor's device, like the rest of the site.
      theme: 'auto',
      'response-field-name': TOKEN_FIELD,
    });
  }

  function mount() {
    if (widgetId !== undefined) return;
    // A failed download is tried again by the next interaction.
    loadTurnstile().then(render, () => {});
  }

  form.addEventListener('focusin', mount);
  form.addEventListener('pointerdown', mount);
  // Modal.astro fires this as the dialog opens, before it moves focus in.
  form.closest('.modal')?.addEventListener('modal:open', mount);

  return {
    mount,
    reset() {
      if (widgetId !== undefined) getTurnstileApi()?.reset(widgetId);
    },
  };
}
