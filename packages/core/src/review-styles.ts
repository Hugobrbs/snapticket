// Styles du panneau « Recette », chargés avec lui (import dynamique). Mêmes variables --st-* que styles.ts.
export const styles = /* css */ `
.review-panel {
  --st-ok: var(--st-success-text);
  --st-ko: var(--st-danger-text);
  --st-wait: var(--st-warning-text);
  position: fixed;
  top: calc(16px + var(--st-my, 0px));
  translate: var(--st-mx, 0px) 0;
  bottom: 16px;
  display: flex;
  flex-direction: column;
  width: min(400px, calc(100vw - 32px));
  overflow: hidden;
  border-radius: var(--st-radius);
  background: var(--st-bg);
  box-shadow: 0 24px 60px -16px rgba(14, 18, 27, 0.35), 0 0 0 1px var(--st-border);
  animation: st-review-in 0.5s var(--st-ease) both;
}
.review-panel.side-right { right: 16px; --st-from: 60px; }
.review-panel.side-left { left: 16px; --st-from: -60px; }
.review-panel.leaving { pointer-events: none; animation: st-review-out 0.18s ease both; }
@keyframes st-review-in { from { opacity: 0; transform: translateX(var(--st-from)) scale(0.985); } }
@keyframes st-review-out { to { opacity: 0; transform: translateX(var(--st-from)); } }
.review-panel.folded { bottom: auto; }
.review-panel.folded .review-body, .review-panel.folded .review-foot, .review-panel.folded .review-notice { display: none; }
.review-panel header { position: relative; flex-shrink: 0; cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; display: flex; align-items: center; gap: 10px; padding: 12px 12px 12px 16px; border-bottom: 1px solid var(--st-border); }
.review-panel.folded header { border-bottom: 0; }
.review-panel.moving { box-shadow: 0 32px 72px -12px rgba(14, 18, 27, 0.5), 0 0 0 1px var(--st-border-strong); }
/* Poignée : un trait en haut de l'en-tête, avec une zone de saisie plus large. */
.review-panel .grip { position: absolute; top: 5px; left: 50%; width: 36px; height: 4px; margin-left: -18px; border-radius: 99px; background: var(--st-border-strong); transition: background 0.2s ease, width 0.3s var(--st-spring), margin 0.3s var(--st-spring); }
.review-panel .grip::after { content: ""; position: absolute; inset: -5px -12px; }
.review-panel header:hover .grip { width: 48px; margin-left: -24px; background: var(--st-soft); }
.review-panel .badge {
  display: grid; place-items: center; flex-shrink: 0; width: 40px; height: 40px;
  border-radius: 50%; background: var(--st-bg); color: var(--st-muted); box-shadow: 0 0 0 1px var(--st-border) inset, var(--st-shadow-xs);
}
.review-panel .badge svg { width: 18px; height: 18px; }
.review-panel .heading { flex: 1; min-width: 0; }
.review-panel h2 { margin: 0; overflow: hidden; font-size: 15px; font-weight: 500; line-height: 20px; text-overflow: ellipsis; white-space: nowrap; }
.review-panel h2:focus { outline: none; }
/* Titre d'un ticket : deux lignes, puis l'infobulle. */
.review-panel .icon-btn:not([hidden]) + .badge[hidden] + .heading h2 { display: -webkit-box; white-space: normal; overflow-wrap: anywhere; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.review-panel.folded .icon-btn:not([hidden]) + .badge[hidden] + .heading h2 { -webkit-line-clamp: 1; }
.review-panel .subtitle { margin: 0; overflow: hidden; color: var(--st-muted); font-size: 12px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.review-panel .icon-btn { flex-shrink: 0; }
:host([data-reviewing]) .toast { top: auto; bottom: 16px; }
:host([data-reviewing]) .toast.pos-bottom-right, :host([data-reviewing]) .toast.pos-top-right { right: 432px; }
:host([data-reviewing]) .toast.pos-bottom-left, :host([data-reviewing]) .toast.pos-top-left { left: 432px; }
@media (max-width: 860px) {
  :host([data-reviewing]) .toast.toast { top: 12px; right: 12px; bottom: auto; left: 12px; }
}
.review-notice { margin: 0; padding: 10px 16px; font-size: 13px; animation: st-rise 0.3s var(--st-ease) both; }
.review-notice.ok { background: color-mix(in srgb, var(--st-success) 12%, var(--st-bg)); color: var(--st-ok); }
.review-notice.warn { background: color-mix(in srgb, var(--st-warning) 10%, var(--st-bg)); color: var(--st-wait); }
.review-body { display: flex; flex: 1; flex-direction: column; gap: 14px; min-height: 0; padding: 14px 16px; overflow: hidden auto; overscroll-behavior: contain; }
.review-body > * { flex-shrink: 0; }
/* data-enter : posé par review.ts quand la vue change (ticket ouvert, retour, filtre), jamais à un simple rafraîchissement. */
[data-enter="up"] .review-body > * { animation: st-rise 0.45s var(--st-ease) both; }
[data-enter="forward"] .review-body > * { --st-shift: 36px; animation: st-shift 0.45s var(--st-ease) both; }
[data-enter="back"] .review-body > * { --st-shift: -36px; animation: st-shift 0.45s var(--st-ease) both; }
[data-enter] .review-body > :nth-child(2) { animation-delay: 45ms; }
[data-enter] .review-body > :nth-child(3) { animation-delay: 90ms; }
[data-enter] .review-body > :nth-child(n + 4) { animation-delay: 135ms; }
[data-enter="filter"] .review-list li, [data-enter="up"] .review-list li, [data-enter] .criterion { animation: st-rise 0.45s var(--st-ease) both; }
[data-enter] :is(.review-list li, .criterion):nth-child(2) { animation-delay: 50ms; }
[data-enter] :is(.review-list li, .criterion):nth-child(3) { animation-delay: 100ms; }
[data-enter] :is(.review-list li, .criterion):nth-child(4) { animation-delay: 150ms; }
[data-enter] :is(.review-list li, .criterion):nth-child(n + 5) { animation-delay: 200ms; }
[data-enter] .review-foot > .btn { animation: st-pop 0.45s var(--st-spring) 0.12s both; }
[data-enter] .review-foot > .btn:nth-child(2) { animation-delay: 0.17s; }
[data-enter] .review-foot > .btn:nth-child(3) { animation-delay: 0.22s; }
@keyframes st-shift { from { opacity: 0; transform: translateX(var(--st-shift)); } }
/* Chargement : la forme des tickets à venir. */
.review-skeleton { display: grid; gap: 8px; }
.review-skeleton i { height: 96px; border-radius: 14px; background: linear-gradient(100deg, var(--st-weak) 40%, var(--st-border) 50%, var(--st-weak) 60%) 0 0 / 250% 100%; animation: st-shimmer 1.4s linear infinite; }
.review-skeleton i:nth-of-type(2) { opacity: 0.7; }
.review-skeleton i:nth-of-type(3) { opacity: 0.4; }

.review-bar { height: 6px; overflow: hidden; border-radius: 99px; background: var(--st-border); }
.review-bar i { display: block; height: 100%; border-radius: inherit; background: var(--st-accent); animation: st-grow 0.9s var(--st-ease) 0.15s backwards; }
.review-bar[data-done] i { background: linear-gradient(110deg, var(--st-success) 40%, color-mix(in srgb, var(--st-success) 45%, #fff) 50%, var(--st-success) 60%) 0 0 / 250% 100%; animation: st-grow 0.9s var(--st-ease) 0.15s backwards, st-shimmer 2.4s linear infinite; }
@keyframes st-grow { from { width: var(--st-was, 0%); } }
/* Sélecteur segmenté : la case choisie se pose, blanche, sur la piste grise. */
.review-filters { display: flex; gap: 2px; padding: 4px; overflow-x: auto; scrollbar-width: none; border-radius: var(--st-control-radius); background: var(--st-weak); }
.chip {
  display: inline-flex; align-items: center; flex: 1 0 auto; justify-content: center; gap: 5px; height: 28px; padding: 0 7px; border: 0; border-radius: 6px;
  background: transparent; color: var(--st-muted); font-size: 12px; font-weight: 500; transition: background 0.2s ease, color 0.2s ease;
}
.chip:hover { color: var(--st-fg); }
.chip:active { transform: scale(0.96); }
.chip { position: relative; isolation: isolate; }
.chip[aria-pressed="true"] { color: var(--st-fg); }
.chip[aria-pressed="true"]::before { content: ""; position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: var(--st-raise, var(--st-bg)); box-shadow: 0 6px 10px rgba(14, 18, 27, 0.06), 0 2px 4px rgba(14, 18, 27, 0.05); }
/* La case blanche glisse depuis le filtre précédent (écart et largeur posés par review.ts). */
.chip.slid::before { transform-origin: 0 50%; animation: st-thumb 0.4s cubic-bezier(0.65, 0, 0.35, 1); }
@keyframes st-thumb { from { transform: translateX(var(--st-dx)) scaleX(var(--st-sx)); } }
:host([data-theme="dark"]) .chip[aria-pressed="true"] { --st-raise: #333333; }
@media (prefers-color-scheme: dark) { :host([data-theme="auto"]) .chip[aria-pressed="true"] { --st-raise: #333333; } }
.chip-count { font-size: 11px; font-variant-numeric: tabular-nums; opacity: 0.75; }
.review-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.review-list li { min-width: 0; }
.review-row {
  display: grid; gap: 5px; width: 100%; padding: 12px; border: 0; border-radius: 14px; background: var(--st-bg); text-align: start;
  box-shadow: 0 0 0 1px var(--st-border) inset; transition: background 0.2s ease, box-shadow 0.2s ease, transform 0.2s var(--st-ease);
}
.review-row:hover { background: var(--st-weak); box-shadow: 0 0 0 1px var(--st-border-strong) inset; transform: translateY(-2px); }
.review-row:active { transform: scale(0.985); }
/* Réponse à lire : carte bleutée. */
.row-answered { background: var(--st-accent-soft); box-shadow: 0 0 0 1px color-mix(in srgb, var(--st-accent) 45%, transparent) inset; }
.row-answered:hover { background: color-mix(in srgb, var(--st-accent) 16%, transparent); box-shadow: 0 0 0 1px var(--st-accent) inset; }
.row-validated .row-title { color: var(--st-muted); }
.row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.row-title { overflow-wrap: anywhere; font-weight: 500; }
.row-meta { color: var(--st-muted); font-size: 12px; }

.state { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border-radius: 6px; background: var(--st-weak); color: var(--st-muted); font-size: 12px; font-weight: 500; white-space: nowrap; }
.state svg { width: 13px; height: 13px; }
.state-question { background: color-mix(in srgb, var(--st-warning) 10%, transparent); color: var(--st-wait); }
.state-answered { background: var(--st-accent-soft); color: var(--st-accent-text); }
.state-bug { background: color-mix(in srgb, var(--st-danger) 10%, transparent); color: var(--st-ko); }
.state-retest { background: color-mix(in srgb, var(--st-feature) 12%, transparent); color: var(--st-feature-text); }
.state-validated { background: color-mix(in srgb, var(--st-success) 14%, transparent); color: var(--st-ok); }
.review-state { display: flex; align-items: center; gap: 8px; color: var(--st-muted); font-size: 12px; }
.review-state .ticket-link { margin-inline-start: auto; }
.state.changed { animation: st-bump 0.6s var(--st-spring); }
.state.changed svg path { animation: st-draw 0.7s var(--st-ease) backwards; }
.review-panel .heading { animation: st-slide-right 0.5s var(--st-ease) 0.12s both; }
/* Ticket validé : une poignée de confettis part du bouton. */
.confetti { position: absolute; right: 25%; bottom: 40px; z-index: 2; pointer-events: none; }
.confetti i { position: absolute; width: 7px; height: 11px; border-radius: 2px; background: var(--st-accent); animation: st-confetti 1.3s cubic-bezier(0.12, 0.7, 0.4, 1) both; }
.confetti i:nth-child(5n + 2) { background: var(--st-success); }
.confetti i:nth-child(5n + 3) { background: var(--st-warning); }
.confetti i:nth-child(5n + 4) { background: var(--st-feature); }
.confetti i:nth-child(5n) { width: 8px; height: 8px; border-radius: 50%; background: var(--st-ai-c); }
@keyframes st-confetti {
  from { transform: none; opacity: 1; }
  55% { transform: translate(var(--x), var(--y)) rotate(calc(var(--r) * 0.6)); opacity: 1; }
  to { transform: translate(calc(var(--x) * 1.15), calc(var(--y) + 170px)) rotate(var(--r)); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) { .confetti { display: none; } }

.review-section h3, .review-section summary { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; color: var(--st-muted); font-size: 12px; font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }
.review-section summary { cursor: pointer; list-style: none; }
.review-section summary::-webkit-details-marker { display: none; }
.review-section summary::before { content: ""; width: 6px; height: 6px; border: solid var(--st-muted); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); transition: transform 0.2s ease; }
.review-section[open] summary::before { transform: rotate(45deg); }
.criteria { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.criterion {
  display: flex; align-items: flex-start; gap: 10px; padding: 10px 10px 10px 12px; border-radius: 12px;
  box-shadow: 0 0 0 1px var(--st-border) inset; transition: background 0.25s ease, box-shadow 0.25s ease;
}
.criterion.is-ok { background: color-mix(in srgb, var(--st-success) 8%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--st-success) 40%, transparent) inset; }
.criterion.is-ko { background: color-mix(in srgb, var(--st-danger) 7%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--st-danger) 40%, transparent) inset; }
.criterion-text { flex: 1; min-width: 0; padding-top: 4px; overflow-wrap: anywhere; }
.criterion-text p { margin: 0; }
.criterion-text ul { display: grid; gap: 2px; margin: 6px 0 0; padding: 0; color: var(--st-muted); font-size: 13px; list-style: none; }
.criterion-text b { color: var(--st-accent-text); font-weight: 600; }
.verdicts { display: flex; gap: 4px; }
.verdict { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 8px; background: var(--st-weak); color: var(--st-muted); transition: background 0.2s ease, color 0.2s ease, transform 0.2s var(--st-ease); }
.verdict:hover { transform: scale(1.08); }
.verdict:active { transform: scale(0.88); }
.is-fresh.is-ok .verdict[aria-pressed="true"] { animation: st-bump 0.45s var(--st-spring); }
.is-fresh.is-ko .verdict[aria-pressed="true"] { animation: st-shake 0.4s ease; }
.is-fresh { animation: st-tint 0.5s ease; }
@keyframes st-tint { from { background: transparent; box-shadow: 0 0 0 1px var(--st-border) inset; } }
.verdict svg { width: 16px; height: 16px; }
.verdict.ok:hover { color: var(--st-ok); }
.verdict.ko:hover { color: var(--st-ko); }
.verdict.ok[aria-pressed="true"] { background: var(--st-gloss), #1a7544; color: #fff; box-shadow: var(--st-raised); }
.verdict.ko[aria-pressed="true"] { background: var(--st-gloss), #d02533; color: #fff; box-shadow: var(--st-raised); }

.thread { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.bubble { max-width: 94%; min-width: 0; padding: 9px 12px; border-radius: 14px; background: var(--st-weak); overflow-wrap: anywhere; }
/* Message arrivé pendant qu'on regarde : il sort de son côté. */
.bubble.new { transform-origin: 0 100%; animation: st-pop 0.5s var(--st-spring) both; }
.bubble.from-tester.new { transform-origin: 100% 100%; }
.bubble.from-tester { justify-self: end; border-bottom-right-radius: 5px; background: var(--st-accent-soft); }
.bubble.from-agent, .bubble.from-team { justify-self: start; border-bottom-left-radius: 5px; }
.bubble p { margin: 0; white-space: pre-wrap; }
.bubble .bubble-head { display: flex; align-items: baseline; gap: 6px; margin-bottom: 3px; color: var(--st-muted); font-size: 12px; }
.bubble-head b { color: var(--st-fg); font-weight: 600; }
.bubble-head time { margin-inline-start: auto; white-space: nowrap; }
.waiting { display: flex; align-items: center; gap: 10px; margin: 10px 0 0; color: var(--st-muted); font-size: 13px; }
.waiting i { display: inline-flex; gap: 4px; }
.waiting i b { width: 6px; height: 6px; border-radius: 50%; background: var(--st-accent-text); animation: st-dot 1.2s ease-in-out infinite; }
.waiting i b:nth-child(2) { animation-delay: 0.15s; }
.waiting i b:nth-child(3) { animation-delay: 0.3s; }
@keyframes st-dot { 0%, 60%, 100% { opacity: 0.3; transform: none; } 30% { opacity: 1; transform: translateY(-3px); } }

.md { display: grid; gap: 8px; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
.md p, .md blockquote, .md pre { margin: 0; }
.md p { white-space: pre-line; }
.md .md-title { font-weight: 600; }
.md a { color: var(--st-accent-text); }
.md code { padding: 1px 5px; border-radius: 5px; background: color-mix(in srgb, var(--st-fg) 7%, transparent); font: 12px/18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.md pre { max-height: 260px; padding: 10px 12px; overflow: auto; border-radius: 10px; background: color-mix(in srgb, var(--st-fg) 5%, transparent); }
.md pre code { padding: 0; background: none; white-space: pre; }
.md blockquote { display: grid; gap: 6px; padding-inline-start: 10px; border-inline-start: 3px solid var(--st-border-strong); color: var(--st-muted); }
.md hr { width: 100%; margin: 2px 0; border: 0; border-top: 1px solid var(--st-border); }
.md-list { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
.md-list li { display: flex; gap: 8px; }
.md-list li > :last-child { min-width: 0; }
.md-marker { flex-shrink: 0; color: var(--st-muted); }
.md-mention { color: var(--st-accent-text); font-weight: 500; }
.md-table { overflow-x: auto; }
.md table { border-collapse: collapse; font-size: 12px; }
.md th, .md td { padding: 4px 8px; border: 1px solid var(--st-border); text-align: start; }

.review-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; margin: 0; padding: 36px 16px; color: var(--st-muted); text-align: center; }
.review-empty p { margin: 0; }
.review-empty > svg { width: 32px; height: 32px; opacity: 0.5; }
.review-empty > svg path { animation: st-draw 1.2s var(--st-ease) backwards; }
.review-note { margin: 0; color: var(--st-muted); font-size: 13px; }
.review-foot { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid var(--st-border); background: var(--st-bg); }
.review-foot > .btn { flex: 1; min-width: 0; padding: 0 8px; }
.btn.bug { color: var(--st-ko); }
.btn.bug.strong { background: var(--st-gloss), #d02533; color: #fff; box-shadow: var(--st-raised); }
.btn.bug.strong:hover { background: var(--st-gloss), #ad1f2b; color: #fff; box-shadow: var(--st-raised-hover); }
.composer { display: grid; flex: 1; gap: 8px; min-width: 0; animation: st-rise 0.35s var(--st-ease) both; }
.composer .input { min-height: 72px; max-height: 200px; }
.composer-actions { display: flex; justify-content: flex-end; gap: 8px; }

@media (max-width: 560px) {
  .review-panel, .review-panel.side-left, .review-panel.side-right { inset: auto 0 0 0; translate: none; width: 100%; max-height: 72dvh; border-radius: 20px 20px 0 0; }
  .review-panel:not(.folded) { height: 72dvh; }
  .review-panel .grip { display: none; }
  .review-panel header { cursor: auto; touch-action: auto; }
  .review-foot { padding-bottom: max(12px, env(safe-area-inset-bottom)); }
  .review-foot > .btn svg { display: none; }
}
`;
