// Styles de la dictée : ajoutés au Shadow DOM du widget au premier « Dicter », chargés avec elle (import
// dynamique). Minifiés au build comme styles.ts. Mêmes variables --st-* et mêmes animations.
export const styles = /* css */ `
/* Dictée : pastille dans le coin, au-dessus du calque de sélection, jamais bloquante pour la page. */
.dictation {
  position: fixed;
  z-index: 1;
  display: grid;
  gap: 10px;
  width: min(360px, calc(100vw - 2 * var(--st-x)));
  padding: 14px;
  border-radius: 16px;
  background: var(--st-bg);
  box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border);
  animation: st-rise 0.3s var(--st-ease) both;
}
.dict-head { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; color: var(--st-muted); }
.dict-head strong { flex: 1; font-weight: 500; color: var(--st-fg); }
.dict-time { font-variant-numeric: tabular-nums; }
.rec-dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--st-danger);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--st-danger) 20%, transparent);
  animation: st-pulse 1.2s ease-in-out infinite;
}
.dict-text { max-height: 100px; margin: 0; overflow-y: auto; overflow-wrap: anywhere; white-space: pre-wrap; }
.dict-text .interim, .dict-placeholder { color: var(--st-muted); }
.dict-note, .dict-message { margin: 0; font-size: 13px; color: var(--st-muted); }
/* Téléchargement du modèle : barre indéterminée (le navigateur ne donne pas d'avancement). */
.dict-progress { position: relative; height: 4px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--st-accent) 16%, transparent); }
.dict-progress::after { content: ""; position: absolute; inset: 0; width: 40%; border-radius: inherit; background: var(--st-accent); animation: st-dict-progress 1.4s ease-in-out infinite; }
@keyframes st-dict-progress { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
@media (prefers-reduced-motion: reduce) { .dict-progress::after { animation: none; width: 100%; opacity: .45; } }
.dict-message { color: var(--st-fg); }
.dict-error { padding-left: 10px; box-shadow: 3px 0 0 var(--st-danger) inset; }
.dict-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.dict-actions .btn:first-child:not(:last-child) { margin-right: auto; }
/* Capture en cours de sélection : la pastille se réduit à son indicateur, transparente au pointeur. */
.dictation.busy { pointer-events: none; gap: 0; padding: 10px 14px; width: auto; }
.dictation.busy > :not(.dict-head) { display: none; }
`;
