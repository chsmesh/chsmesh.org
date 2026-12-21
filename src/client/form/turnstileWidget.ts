// The Cloudflare Turnstile check on a SubmissionForm.astro form.
//
// Turnstile is loaded and rendered lazily, the first time someone opens or
// touches the form: a page view alone never contacts Cloudflare. The script is
// loaded with ?render=explicit (src/client/form/turnstileLoader.ts), so nothing
// renders until mount() below asks for it.
import { loadTurnstile } from './turnstileLoader.ts';

// The subset of the Turnstile client API this form uses.
// https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
interface TurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined;
  reset: (widgetId?: string) => void;
}

/** The hidden input Turnstile writes its token into. */
export const TOKEN_FIELD = 'cf-turnstile-response';

export interface FormTurnstile {
  /** Load and render the widget, if that has not happened yet. */
  mount(): void;
  /** Tokens are single use: call after every attempt, successful or not. */
  reset(): void;
  /**
   * True once the script has failed to load (blocked or offline), until a
   * later attempt succeeds. Each mount() still tries again.
   */
  failed(): boolean;
}

/**
 * Set up the widget in `form`'s `[data-turnstile]` slot. Returns null when the
 * form has no slot, which is a form that is sent without a check.
 */
export function initFormTurnstile(
  win: Window,
  form: HTMLFormElement,
  options: { siteKey: string; action: string; load?: () => Promise<void> }
): FormTurnstile | null {
  const slot = form.querySelector<HTMLElement>('[data-turnstile]');
  if (!slot) return null;
  const load = options.load ?? (() => loadTurnstile(win.document));
  // Set by the Turnstile script once it has run.
  const getTurnstileApi = (): TurnstileApi | undefined => (win as { turnstile?: TurnstileApi }).turnstile;
  let widgetId: string | undefined;
  let loadFailed = false;

  // Arrow functions, not declarations, so the null check on `slot` still
  // narrows inside them.
  const render = () => {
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
  };

  const mount = () => {
    if (widgetId !== undefined) return;
    // A failed download is tried again by the next interaction. It is
    // remembered meanwhile, so the form can say the check is blocked rather
    // than ask the visitor to wait for it.
    load().then(
      () => {
        loadFailed = false;
        render();
      },
      () => {
        loadFailed = true;
      }
    );
  };

  form.addEventListener('focusin', mount);
  form.addEventListener('pointerdown', mount);
  // Modal.astro fires this as the dialog opens, before it moves focus in.
  form.closest('.modal')?.addEventListener('modal:open', mount);

  return {
    mount,
    reset() {
      if (widgetId !== undefined) getTurnstileApi()?.reset(widgetId);
    },
    failed: () => loadFailed,
  };
}
