import { h, icon, ICONS, reveal } from "./dom";
import type { Messages } from "./i18n";
import type { ConsoleEntry, NetworkEntry, StepEntry } from "./types";

// Case « Joindre… » du formulaire, et le détail de ce qui part : étapes, console, requêtes en échec.

interface Recorded {
  steps(): StepEntry[];
  console(): ConsoleEntry[];
  network(): NetworkEntry[];
}

const time = (at: string) => {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  return [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
};

const line = (kind: string, text: string, at: string, tone = "") =>
  h("li", { class: tone ? `log is-${tone}` : "log" }, h("span", { class: "log-kind" }, kind), h("span", { class: "log-text" }, text), h("time", {}, time(at)));

const section = (title: string, lines: HTMLElement[]) =>
  lines.length > 0 && h("section", {}, h("h3", {}, title, h("span", { class: "log-count" }, String(lines.length))), h("ol", {}, ...lines));

/** Renvoie la case (pied de la fenêtre) et le détail, caché tant qu'on ne le demande pas. */
export function technicalChoice(t: Messages, recorder: Recorded, checked: boolean, onChange: (checked: boolean) => void) {
  const input = h("input", { type: "checkbox", name: "technical" });
  input.checked = checked;
  const label = h("span", {});
  const details = h("div", { class: "logs", id: "st-logs", role: "region", "aria-label": t.technicalDetails, tabindex: 0, hidden: true });
  const toggle = h(
    "button",
    { class: "log-toggle", type: "button", "aria-expanded": "false", "aria-controls": "st-logs", "aria-label": t.technicalDetails },
    h("span", {}, t.technicalShow),
    icon(ICONS.expand),
  );

  // Relu à l'ouverture : l'app a pu continuer à travailler derrière la fenêtre. C'est ce qui partira.
  const read = () => {
    const steps = recorder.steps();
    const messages = recorder.console();
    const requests = recorder.network();
    const count = t.technicalCount(steps.length, messages.length, requests.length);
    label.textContent = count ? t.attach(count) : t.technical;
    toggle.hidden = !count;
    let path: string | undefined;
    details.replaceChildren(
      ...[
        section(
          t.logs.steps,
          steps.map((step) => {
            // La page n'est rappelée que lorsqu'elle change ; une navigation la porte déjà.
            const page = step.type !== "navigate" && step.path && step.path !== path ? ` · ${step.path}` : "";
            path = step.path ?? (step.type === "navigate" ? step.label : path);
            return line(t.stepTypes[step.type], step.label + page, step.at);
          }),
        ),
        section(t.logs.console, messages.map((entry) => line(entry.level === "error" ? t.logs.error : t.logs.warn, entry.message, entry.at, entry.level))),
        section(
          t.logs.network,
          requests.map((entry) => line(entry.status ? String(entry.status) : t.logs.unreachable, `${entry.method} ${entry.url}`, entry.at, "error")),
        ),
      ].filter((el): el is HTMLElement => !!el),
    );
  };
  read();

  const paint = () => details.classList.toggle("off", !input.checked);
  paint();
  input.addEventListener("change", () => {
    onChange(input.checked);
    paint();
  });
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    if (open) read();
    toggle.setAttribute("aria-expanded", String(open));
    toggle.firstElementChild!.textContent = open ? t.technicalHide : t.technicalShow;
    reveal(details, open);
  });

  return { details, choice: h("div", { class: "attach" }, h("label", { class: "check", title: t.technical }, input, label), toggle) };
}
