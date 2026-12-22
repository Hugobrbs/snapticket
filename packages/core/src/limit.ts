import type { SendLimit } from "./api";
import { h, setTip } from "./dom";
import { span, type Messages } from "./i18n";

// Envois encore permis, dans l'en-tête du formulaire. Le serveur limite les envois par adresse : le testeur le
// sait avant d'écrire, et non au moment d'un refus.

/** Une minute au moins : « 0 min » ne dirait rien. */
export const minutes = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

const TICK_MS = 20_000;
/** Un serveur qui répond « 0 ms » sans fin ne doit pas être rappelé en boucle. */
const MIN_TICK_MS = 2_000;

export function limitPill(t: Messages, read: (signal: AbortSignal) => Promise<SendLimit | null>): { element: HTMLElement; stop(): void } {
  const ring = h("i", { "aria-hidden": "true" });
  const count = h("b", { "aria-hidden": "true" });
  const text = h("span", {});
  const element = h("p", { class: "limit", role: "status", hidden: true }, ring, count, text);
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const refresh = async () => {
    let limit: SendLimit | null;
    try {
      limit = await read(abort.signal);
    } catch {
      return; // serveur qui ne le dit pas : rien à montrer, l'envoi marche quand même
    }
    if (abort.signal.aborted || !limit || limit.max <= 0) return;
    const { max, remaining, windowMs, resetInMs } = limit;
    // Écran étroit : le nombre reste, sa phrase n'est plus que lue (feuille de style).
    const phrase = remaining > 0 ? t.limit.left(remaining) : t.limit.full(minutes(resetInMs));
    const number = remaining > 0 ? String(remaining) : span(minutes(resetInMs));
    count.textContent = number;
    text.textContent = phrase;
    setTip(element, t.limit.hint(max, minutes(windowMs), resetInMs ? minutes(resetInMs) : 0));
    element.classList.toggle("low", remaining > 0 && remaining <= Math.max(1, max / 5));
    element.classList.toggle("full", remaining === 0);
    ring.style.setProperty("--st-part", String(Math.min(1, remaining / max)));
    element.hidden = false;
    // Limite atteinte : le temps restant avance, puis le compteur revient.
    if (!remaining) timer = setTimeout(() => void refresh(), Math.max(MIN_TICK_MS, Math.min(TICK_MS, resetInMs + 500)));
  };
  void refresh();

  return {
    element,
    stop() {
      abort.abort();
      clearTimeout(timer);
    },
  };
}
