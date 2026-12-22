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
  translate: var(--st-mx, 0px) var(--st-my, 0px);
  animation: st-pop 0.5s var(--st-spring) both;
}
.dictation[data-movable] .dict-head { cursor: grab; touch-action: none; user-select: none; -webkit-user-select: none; }
/* Écoute : liseré dégradé qui défile et halo coloré qui respire. */
.dictation::before {
  content: "";
  position: absolute;
  inset: 0;
  padding: 1.5px;
  border-radius: inherit;
  pointer-events: none;
  background: var(--st-ai-gradient) 0 0 / 200% 100%;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  opacity: 0;
  transition: opacity 0.4s ease;
  animation: st-flow 4s linear infinite paused;
}
.dictation.listening::before { opacity: 1; animation-play-state: running; }
.dictation.listening {
  box-shadow: var(--st-shadow-float), 0 0 32px -10px var(--st-ai-glow);
  animation: st-pop 0.5s var(--st-spring) both, st-glow 3.2s ease-in-out infinite;
}
.dictation.listening.speaking { box-shadow: var(--st-shadow-float), 0 0 40px -6px var(--st-ai-glow); }
.dict-head { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; color: var(--st-muted); }
.dict-head strong { font-weight: 500; color: var(--st-fg); }
.dict-head > :last-child:not(strong) { margin-left: auto; }
.dict-head .wave { margin-left: auto; }
.dict-head .wave + .dict-time { margin-left: 0; }
.dictation > * { animation: st-rise 0.4s var(--st-ease) both; }
.dictation > :nth-child(2) { animation-delay: 50ms; }
.dictation > :nth-child(n + 3) { animation-delay: 100ms; }
/* Icône d'aide : son texte s'ouvre dans l'infobulle du widget. */
.tip { display: grid; place-items: center; width: 24px; height: 24px; margin: -2px 0; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--st-muted); transition: background 0.2s ease, color 0.2s ease; }
.tip:hover, .tip:focus { background: var(--st-weak); color: var(--st-fg); }
.tip svg { width: 16px; height: 16px; }
.dict-time { font-variant-numeric: tabular-nums; }
/* Dans le fil de la recette : à la place du champ, sans ombre portée. */
.dictation.inline { position: relative; z-index: auto; width: auto; padding: 12px; border-radius: 14px; box-shadow: 0 0 0 1px var(--st-border); translate: none; animation: st-rise 0.35s var(--st-ease) both; }
.dictation.inline.listening { box-shadow: 0 0 22px -12px var(--st-ai-glow); }
.dictation.inline.listening.speaking { box-shadow: 0 0 28px -8px var(--st-ai-glow); }
/* Micro : pastille dégradée, ondes qui s'en échappent (plus vite quand la voix est détectée). */
.mic {
  position: relative;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: -2px 2px -2px 0;
  border-radius: 50%;
  color: #ffffff;
  background: linear-gradient(135deg, var(--st-ai-a), var(--st-ai-b) 55%, var(--st-ai-c)) 0 0 / 220% 220%;
  box-shadow: 0 4px 12px -4px var(--st-ai-glow);
  animation: st-orb 4s ease-in-out infinite;
}
.mic svg { position: relative; width: 15px; height: 15px; }
.mic::before, .mic::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--st-ai-b) 75%, transparent);
  animation: st-ripple 2.4s cubic-bezier(0, 0.55, 0.45, 1) infinite;
}
.mic::after { border-color: color-mix(in srgb, var(--st-ai-c) 75%, transparent); animation-delay: -1.2s; }
.speaking .mic { animation: st-orb 4s ease-in-out infinite, st-throb 0.45s ease-in-out infinite alternate; }
.speaking .mic::before, .speaking .mic::after { animation-duration: 1.2s; }
.speaking .mic::after { animation-delay: -0.6s; }
/* Point rouge : le micro est ouvert. Cerclé du fond pour rester net sur le dégradé. */
.rec-dot {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--st-danger);
  box-shadow: 0 0 0 2px var(--st-bg);
  animation: st-pulse 1.2s ease-in-out infinite;
}
/* Onde : cinq barres qui ondulent doucement au repos, et dansent quand la voix est détectée. */
.wave { display: inline-flex; align-items: center; gap: 2px; height: 18px; }
.wave i {
  width: 3px;
  height: 100%;
  border-radius: 2px;
  background: linear-gradient(180deg, var(--st-ai-c), var(--st-ai-b) 50%, var(--st-ai-a));
  transform: scaleY(0.22);
  animation: st-wave-idle 1.8s ease-in-out infinite;
}
.wave i:nth-child(2) { animation-delay: -0.3s; }
.wave i:nth-child(3) { animation-delay: -0.6s; }
.wave i:nth-child(4) { animation-delay: -0.9s; }
.wave i:nth-child(5) { animation-delay: -1.2s; }
.speaking .wave i { animation-name: st-wave; animation-duration: 0.62s; }
.speaking .wave i:nth-child(2) { animation-duration: 0.8s; }
.speaking .wave i:nth-child(3) { animation-duration: 0.54s; }
.speaking .wave i:nth-child(4) { animation-duration: 0.9s; }
.speaking .wave i:nth-child(5) { animation-duration: 0.7s; }
/*
 * Transcription par le serveur : le widget entend le micro, l'animation suit donc la vraie voix. --st-level
 * (0 à 1, lissé à chaque image) gonfle le micro, son halo et les barres de l'onde ; chaque barre a sa propre
 * amplitude (--k) et sa propre inertie, pour une onde vivante plutôt qu'un bloc qui monte et descend.
 */
.hub .mic {
  transform: scale(calc(1 + var(--st-level, 0) * 0.18));
  box-shadow: 0 4px 12px -4px var(--st-ai-glow), 0 0 0 calc(var(--st-level, 0) * 7px) color-mix(in srgb, var(--st-ai-b) 22%, transparent);
  transition: transform 0.1s ease-out, box-shadow 0.12s ease-out;
}
.hub.speaking .mic { animation: st-orb 4s ease-in-out infinite; }
.hub .wave i {
  animation: none;
  transform: scaleY(clamp(0.16, calc(0.16 + var(--st-level, 0) * var(--k)), 1));
  transition: transform 0.09s ease-out;
}
.hub .wave i:nth-child(1) { --k: 0.62; transition-duration: 0.16s; }
.hub .wave i:nth-child(2) { --k: 1.05; transition-duration: 0.11s; }
.hub .wave i:nth-child(3) { --k: 1.4; }
.hub .wave i:nth-child(4) { --k: 0.95; transition-duration: 0.13s; }
.hub .wave i:nth-child(5) { --k: 0.7; transition-duration: 0.19s; }
/* Sans voix, l'onde respire encore doucement : le micro est ouvert, la dictée écoute. */
.hub.listening:not(.speaking) .wave i { animation: st-wave-idle 1.8s ease-in-out infinite; }
.dict-lost { padding: 8px 10px; border-radius: 10px; background: var(--st-weak); }
@media (prefers-reduced-motion: reduce) {
  .hub .mic { transform: none; }
  .hub .wave i { transform: scaleY(0.4); }
}
/* Titre et texte en cours de reconnaissance : reflet qui passe, couleurs lisibles sur le fond. */
.dictation.listening .dict-head strong,
.dict-text .interim {
  background: linear-gradient(90deg, var(--st-shine-base) 0 35%, var(--st-accent-text) 50%, var(--st-shine-base) 65% 100%) 0 0 / 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: st-shimmer 3s linear infinite;
}
.dictation.listening .dict-head strong { --st-shine-base: var(--st-fg); }
.dict-text .interim { --st-shine-base: var(--st-muted); animation-duration: 1.6s; }
@media (forced-colors: active) {
  .dictation.listening .dict-head strong, .dict-text .interim { background: none; color: CanvasText; }
}
.dict-text { max-height: 100px; margin: 0; overflow-y: auto; overflow-wrap: anywhere; white-space: pre-wrap; }
/* Mots qui viennent d'être entendus. */
.dict-text .fresh { animation: st-hear 0.35s ease both; }
@keyframes st-hear { from { opacity: 0; } }
.dict-placeholder { color: var(--st-muted); }
.dictation .spinner { color: var(--st-ai-b); }
.dict-note, .dict-message { margin: 0; font-size: 13px; color: var(--st-muted); }
/* Téléchargement du modèle : barre indéterminée (le navigateur ne donne pas d'avancement). */
.dict-progress { position: relative; height: 4px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--st-accent) 14%, transparent); }
.dict-progress::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 40%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--st-ai-c), var(--st-ai-b), var(--st-ai-a));
  box-shadow: 0 0 10px var(--st-ai-glow);
  animation: st-dict-progress 1.4s ease-in-out infinite;
}
@keyframes st-dict-progress { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
@media (prefers-reduced-motion: reduce) { .dict-progress::after { animation: none; width: 100%; opacity: .45; } }
.dict-message { color: var(--st-fg); }
.dict-error { padding: 8px 10px; border-radius: 10px; background: color-mix(in srgb, var(--st-danger) 9%, transparent); color: var(--st-danger-text); }
/* Fin de la dictée : relire, choisir le type, et créer le ticket. */
.dict-ok { display: grid; place-items: center; width: 28px; height: 28px; margin: -2px 2px -2px 0; border-radius: 50%; background: var(--st-accent-soft); color: var(--st-accent-text); animation: st-pop 0.5s var(--st-spring) both; }
.dict-ok svg { width: 15px; height: 15px; }
.dict-ok svg path { animation: st-draw 0.6s var(--st-ease) 0.2s backwards; }
.dict-types { display: flex; flex-wrap: wrap; gap: 6px; }
.dict-type { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px; border: 0; border-radius: 999px; background: var(--st-weak); color: var(--st-muted); font-size: 12px; font-weight: 500; cursor: pointer; transition: background 0.2s ease, color 0.2s ease, box-shadow 0.2s ease; }
.dict-type svg { width: 13px; height: 13px; }
.dict-type:hover { color: var(--st-fg); }
.dict-type[aria-pressed="true"] { background: var(--st-accent-soft); color: var(--st-accent-text); box-shadow: 0 0 0 1px var(--st-accent-text) inset; animation: st-bump 0.4s var(--st-spring); }
.dict-attach { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--st-muted); font-size: 13px; }
.dict-attach .some { color: var(--st-fg); font-weight: 500; }
.dict-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.dict-actions .btn:first-child:not(:last-child) { margin-right: auto; }
/* Capture en cours de sélection : la pastille se réduit à son indicateur, transparente au pointeur. */
.dictation.busy { pointer-events: none; gap: 0; padding: 10px 14px; width: auto; }
.dictation.busy > :not(.dict-head) { display: none; }
@keyframes st-glow { 50% { box-shadow: var(--st-shadow-float), 0 0 44px -8px var(--st-ai-glow-alt); } }
@keyframes st-orb { 50% { background-position: 100% 100%; } }
@keyframes st-ripple { from { transform: scale(1); opacity: 0.9; } to { transform: scale(1.75); opacity: 0; } }
@keyframes st-throb { to { transform: scale(1.08); } }
@keyframes st-wave-idle { 50% { transform: scaleY(0.42); } }
@keyframes st-wave { 0%, 100% { transform: scaleY(0.28); } 50% { transform: scaleY(1); } }
`;
