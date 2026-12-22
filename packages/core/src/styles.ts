// Styles du widget, injectés dans son Shadow DOM : la page hôte ne les voit pas et ne les casse pas.
//
// Tout passe par des variables --st-* : une application les surcharge avec l'option cssVars,
// ou en CSS sur l'élément hôte (snapticket-widget { --st-font: ...; }), pour reprendre sa charte.
export const styles = /* css */ `
:host {
  all: initial;
  /* Inter si la page l'a déjà : le widget ne télécharge aucune police. */
  --st-font: Inter, "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  --st-accent: #339be3;
  --st-accent-hover: color-mix(in srgb, var(--st-accent) 93%, #000);
  --st-accent-soft: color-mix(in srgb, var(--st-accent) 10%, transparent);
  --st-accent-ring: color-mix(in srgb, var(--st-accent) 18%, transparent);
  --st-on-accent: #ffffff;
  /* L'accent employé comme texte ou contour sur le fond du widget : assombri (clair) ou éclairci (sombre) pour rester lisible. */
  --st-accent-text: color-mix(in oklab, var(--st-accent) 70%, #0e121b);
  --st-bg: #ffffff;
  --st-weak: #f7f7f7;
  --st-fg: #171717;
  --st-muted: #5c5c5c;
  --st-soft: #a3a3a3;
  --st-border: #ebebeb;
  --st-border-strong: #d1d1d1;
  --st-danger: #fb3748;
  --st-success: #1fc16b;
  --st-warning: #fa7319;
  --st-feature: #7d52f4;
  /* Les mêmes, en texte : tirés vers la couleur du texte. */
  --st-danger-text: color-mix(in srgb, var(--st-danger) 72%, var(--st-fg));
  --st-success-text: color-mix(in srgb, var(--st-success) 52%, var(--st-fg));
  --st-warning-text: color-mix(in srgb, var(--st-warning) 62%, var(--st-fg));
  --st-feature-text: color-mix(in srgb, var(--st-feature) 80%, var(--st-fg));
  --st-radius: 20px;
  --st-control-radius: 10px;
  --st-overlay: rgba(51, 51, 51, 0.24);
  --st-blur: 10px;
  --st-shadow: 0 16px 32px -12px rgba(14, 18, 27, 0.1), 0 0 0 1px rgba(14, 18, 27, 0.04);
  --st-shadow-xs: 0 1px 2px rgba(10, 13, 20, 0.04);
  --st-shadow-float: 0 1px 2px rgba(14, 18, 27, 0.12), 0 6px 12px -4px rgba(14, 18, 27, 0.1), 0 20px 32px -12px rgba(14, 18, 27, 0.2);
  /* Bouton plein : léger dégradé vers le bas (jamais plus clair que l'accent, pour le texte blanc), liseré clair, ombre courte. */
  --st-gloss: linear-gradient(180deg, rgba(14, 18, 27, 0), rgba(14, 18, 27, 0.1));
  --st-raised: 0 1px 2px rgba(14, 18, 27, 0.24), 0 0 0 1px rgba(255, 255, 255, 0.12) inset;
  --st-raised-hover: 0 2px 6px rgba(14, 18, 27, 0.24), 0 0 0 1px rgba(255, 255, 255, 0.12) inset;
  /* Champ ou bouton neutre au focus : contour franc, décollé d'un halo gris. */
  --st-focus: 0 0 0 1px var(--st-fg) inset, 0 0 0 2px var(--st-bg), 0 0 0 4px color-mix(in srgb, var(--st-soft) 34%, transparent);
  --st-ease: cubic-bezier(0.16, 1, 0.3, 1);
  /* Dépasse un peu, puis revient : ce qui apparaît ou change d'état sous le doigt. */
  --st-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  /* Touches « IA » : la couleur principale et deux teintes voisines (bleu vif, bleu ciel) pour les dégradés animés. */
  --st-ai-a: var(--st-accent);
  --st-ai-b: color-mix(in oklab, var(--st-accent) 50%, #476cff);
  --st-ai-c: color-mix(in oklab, var(--st-accent) 45%, #47c2ff);
  --st-ai-gradient: linear-gradient(90deg, var(--st-ai-a), var(--st-ai-b), var(--st-ai-c), var(--st-ai-a));
  --st-ai-glow: color-mix(in srgb, var(--st-ai-b) 45%, transparent);
  --st-ai-glow-alt: color-mix(in srgb, var(--st-ai-c) 50%, transparent);
  --st-x: 20px;
  --st-y: 20px;
  font-family: var(--st-font);
  font-size: 14px;
  line-height: 20px;
  letter-spacing: -0.006em;
  color: var(--st-fg);
  -webkit-font-smoothing: antialiased;
}
/* Seul un accent clair est assombri : un accent déjà lisible sur fond blanc garde sa couleur exacte. */
@supports (color: oklch(from red l c h)) {
  :host { --st-accent-text: oklch(from var(--st-accent) min(l, 0.5) c h); }
}
:host([data-theme="dark"]) {
  --st-bg: #171717;
  --st-weak: #1c1c1c;
  --st-fg: #ffffff;
  --st-muted: #a3a3a3;
  --st-soft: #7b7b7b;
  --st-border: #333333;
  --st-border-strong: #5c5c5c;
  --st-accent-soft: color-mix(in srgb, var(--st-accent) 22%, transparent);
  --st-accent-text: color-mix(in oklab, var(--st-accent) 50%, #fff);
  --st-overlay: rgba(51, 51, 51, 0.56);
  --st-shadow: 0 16px 32px -12px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.06);
}
@media (prefers-color-scheme: dark) {
  :host([data-theme="auto"]) {
    --st-bg: #171717;
    --st-weak: #1c1c1c;
    --st-fg: #ffffff;
    --st-muted: #a3a3a3;
    --st-soft: #7b7b7b;
    --st-border: #333333;
    --st-border-strong: #5c5c5c;
    --st-accent-soft: color-mix(in srgb, var(--st-accent) 22%, transparent);
    --st-accent-text: color-mix(in oklab, var(--st-accent) 50%, #fff);
    --st-overlay: rgba(51, 51, 51, 0.56);
    --st-shadow: 0 16px 32px -12px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.06);
  }
}
*, *::before, *::after { box-sizing: border-box; }
button, input, textarea { font: inherit; color: inherit; letter-spacing: inherit; }
button { cursor: pointer; }
[hidden] { display: none !important; }
:focus-visible { outline: 2px solid var(--st-accent-text); outline-offset: 2px; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* Icônes tracées --------------------------------------------------------------- */
/* pathLength vaut 1 (dom.ts) : le trait se dessine de 0 à 1, quelle que soit l'icône. */
.dialog .badge svg path, .launcher:hover svg path, .dictate:hover svg path, .btn:hover > svg path,
.toast .dot svg path, .review-panel .badge svg path, .is-fresh .verdict[aria-pressed="true"] svg path { animation: st-draw 0.6s var(--st-ease) backwards; }
.dialog .badge svg path { animation-duration: 0.9s; animation-delay: 0.2s; }
.toast .dot svg path { animation-delay: 0.25s; }

/* Bouton flottant ------------------------------------------------------------ */
/* « Dicter » et « Signaler » côte à côte, dans le coin choisi. */
/* --st-mx et --st-my : déplacement choisi par l'utilisateur (move.ts), à part des transform des animations. */
.dock { position: fixed; display: flex; align-items: center; gap: 8px; translate: var(--st-mx, 0px) var(--st-my, 0px); will-change: translate; touch-action: none; user-select: none; -webkit-user-select: none; }
.dock.moving, .dock.moving *, .dictation.moving *, .review-panel.moving * { cursor: grabbing !important; }
/* Une ombre, sans transform : les boutons bougent d'un bloc, sur un seul calque. Chacun sur le sien, ils pouvaient se décaler. */
.dock.moving > button:not(.grip) { transform: none; box-shadow: 0 16px 32px -8px rgba(14, 18, 27, 0.4), 0 0 0 1px var(--st-border); }
.grip { padding: 0; border: 0; cursor: grab; touch-action: none; }
.dock .grip {
  position: absolute; right: calc(100% + 6px); width: 18px; height: 32px; border-radius: 8px; box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border);
  background: radial-gradient(circle, var(--st-muted) 1.2px, transparent 1.6px) center / 6px 6px content-box no-repeat, var(--st-bg);
  background-size: 6px 6px, auto; background-repeat: repeat, no-repeat; padding: 7px 3px;
  opacity: 0; scale: 0.8; transition: opacity 0.2s ease, scale 0.3s var(--st-spring);
}
/* Pont invisible : la souris va des boutons à la poignée sans la faire disparaître. */
.dock .grip::after { content: ""; position: absolute; inset: -4px -8px -4px -4px; }
.dock.pos-bottom-left .grip, .dock.pos-top-left .grip { right: auto; left: calc(100% + 6px); }
.dock.pos-bottom-left .grip::after, .dock.pos-top-left .grip::after { inset: -4px -4px -4px -8px; }
.dock:hover .grip, .dock.moving .grip, .grip:focus-visible { opacity: 1; scale: 1; }
@media (hover: none) { .dock .grip { display: none; } }
.dock.pos-bottom-left, .dock.pos-top-left { flex-direction: row-reverse; }
.launcher {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 14px 0 12px;
  border: 0;
  border-radius: var(--st-control-radius);
  /* Reflet (hors champ au repos) au-dessus de la lumière du bouton. */
  background:
    linear-gradient(110deg, transparent 38%, rgba(255, 255, 255, 0.3) 50%, transparent 62%) 160% 0 / 250% 100% no-repeat,
    var(--st-gloss),
    var(--st-accent);
  color: var(--st-on-accent);
  font-weight: 500;
  box-shadow: var(--st-shadow-float), var(--st-raised);
  transition: transform 0.2s var(--st-ease), background-position 0.8s var(--st-ease), box-shadow 0.2s ease;
  /* Entrée, puis un reflet qui repasse de temps en temps. */
  animation: st-pop 0.5s var(--st-spring) 0.12s both, st-sheen 9s ease 0.8s infinite;
}
.launcher:hover {
  background-color: var(--st-accent-hover);
  background-position: -60% 0, 0 0, 0 0;
  box-shadow: var(--st-shadow-float), var(--st-raised-hover);
  transform: translateY(-2px);
  animation: st-pop 0.5s var(--st-spring) 0.12s both;
}
.launcher:active { transform: scale(0.98); }
.launcher svg { width: 18px; height: 18px; }
/* Retour mis de côté : nombre de captures, en pastille claire sur le lanceur. */
.launcher-count {
  min-width: 20px;
  height: 20px;
  margin-right: -6px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--st-on-accent);
  color: color-mix(in oklab, var(--st-accent) 70%, #0e121b);
  font-size: 12px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
}
.dictate {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 14px 0 12px;
  border: 0;
  border-radius: var(--st-control-radius);
  background: var(--st-bg);
  color: var(--st-fg);
  font-weight: 500;
  box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border) inset;
  transition: transform 0.2s var(--st-ease), background-color 0.2s ease;
  animation: st-pop 0.5s var(--st-spring) 0.06s both;
}
.review-open { animation-delay: 0s; }
.dictate:hover { background: var(--st-weak); transform: translateY(-2px); }
/* Liseré « IA » : bande dégradée qui défile sur le bord (masque), au survol et au focus. */
.dictate::before, .box::before, .hint::before, .pill::before, .toast::before {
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
  animation: st-flow 3s linear infinite;
}
.dictate::before { opacity: 0; transition: opacity 0.3s ease; animation-play-state: paused; }
.dictate:hover::before, .dictate:focus-visible::before { opacity: 1; animation-play-state: running; }
.dictate:active { transform: scale(0.98); }
.dictate svg { width: 18px; height: 18px; color: var(--st-accent-text); }
.review-count {
  min-width: 20px;
  height: 20px;
  margin-right: -4px;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--st-accent-soft);
  color: var(--st-accent-text);
  font-size: 12px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
  animation: st-bump 0.5s var(--st-spring);
}
@media (max-width: 480px) { .dictate span { display: none; } .dictate { padding: 0 11px; } }
/* Retours à valider : leur nombre, cerclé de blanc, visible quelle que soit la couleur du lanceur. */
.launcher-dot {
  position: absolute;
  top: -8px;
  right: -8px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 99px;
  background: color-mix(in srgb, var(--st-danger) 84%, #000);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 20px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 0 0 2px #ffffff, 0 2px 6px rgba(14, 18, 27, 0.3);
  animation: st-pop 0.35s var(--st-ease) both;
}
/* Onde, derrière le nombre : la pastille attire l'œil sans bouger. */
.launcher-dot::after { content: ""; position: absolute; z-index: -1; inset: 0; border-radius: inherit; background: var(--st-danger); animation: st-ping 2.4s ease-out infinite; }
.pos-bottom-right { right: var(--st-x); bottom: var(--st-y); }
.pos-bottom-left { left: var(--st-x); bottom: var(--st-y); }
.pos-top-right { right: var(--st-x); top: var(--st-y); }
.pos-top-left { left: var(--st-x); top: var(--st-y); }

/* Sélection ------------------------------------------------------------------ */
.overlay {
  position: fixed;
  inset: 0;
  cursor: crosshair;
  touch-action: none;
  background: rgba(14, 18, 27, 0.08);
  animation: st-fade 0.2s ease both;
}
/* Contour bicolore : le blanc se voit sur un fond sombre, la couleur principale sur un fond clair. */
.box {
  position: fixed;
  left: 0;
  top: 0;
  pointer-events: none;
  border: 2px solid var(--st-accent);
  border-radius: 6px;
  background: color-mix(in srgb, var(--st-accent) 8%, rgba(255, 255, 255, 0.12));
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 3px rgba(14, 18, 27, 0.18), 0 8px 24px -8px rgba(14, 18, 27, 0.35);
  will-change: transform;
  transition: transform 0.12s var(--st-ease), width 0.12s var(--st-ease), height 0.12s var(--st-ease);
}
/* Contour dégradé qui défile par-dessus la bordure (sauf pendant le tracé, en pointillés). */
.box::before { inset: -2px; padding: 2px; border-radius: 6px; animation-duration: 2.4s; }
/* Lueur qui balaie la zone visée. */
.box::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 4px;
  background: linear-gradient(105deg, transparent 40%, rgba(255, 255, 255, 0.45) 50%, transparent 60%) 160% 0 / 260% 100% no-repeat;
  animation: st-scan 2.4s ease-in-out infinite;
}
.box.drawing { border-style: dashed; transition: none; }
.box.drawing::before, .box.drawing::after { display: none; }
.box-label {
  position: absolute;
  left: -4px;
  top: -30px;
  max-width: min(360px, 90vw);
  padding: 3px 8px;
  border-radius: 7px;
  background: #171717;
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.35), 0 6px 16px -4px rgba(14, 18, 27, 0.4);
}

.hint {
  position: fixed;
  top: 16px;
  /* Centrée par les marges : elle peut occuper toute la largeur (left: 50% la limitait à la moitié). */
  left: 12px;
  right: 12px;
  width: fit-content;
  margin-inline: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px 12px;
  max-width: 100%;
  padding: 6px 6px 6px 14px;
  border-radius: 14px;
  background: var(--st-bg);
  box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border);
  white-space: nowrap;
  cursor: default;
  animation: st-drop 0.35s var(--st-ease) both;
}
.hint::before { padding: 1px; opacity: 0.85; animation-duration: 5s; }
.hint > span { white-space: normal; }
.hint > * { animation: st-rise 0.4s var(--st-ease) both; }
.hint > :nth-child(2) { animation-delay: 45ms; }
.hint > :nth-child(3) { animation-delay: 90ms; }
.hint > :nth-child(4) { animation-delay: 135ms; }
.hint > :nth-child(n + 5) { animation-delay: 180ms; }
.hint .count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--st-accent-soft);
  color: var(--st-accent-text);
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}
.hint kbd {
  padding: 1px 6px;
  border: 1px solid var(--st-border);
  border-radius: 6px;
  background: var(--st-weak);
  font-family: inherit;
  font-size: 12px;
  color: var(--st-muted);
}

/* Capture en cours : un calque bloque les clics vers la page. */
.shield { position: fixed; inset: 0; cursor: progress; }
/* Transparente au pointeur : en capture différée, elle ne vole pas le survol de la page. */
.pill {
  pointer-events: none;
  position: fixed;
  bottom: 24px;
  left: 50%;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  border-radius: 12px;
  background: #171717;
  color: #ffffff;
  font-weight: 500;
  box-shadow: var(--st-shadow-float);
  transform: translateX(-50%);
  animation: st-rise-centered 0.3s var(--st-ease) both;
}
.pill::before { animation-duration: 1.6s; }
/* Capture différée : décompte discret dans un coin, hors capture et transparent au pointeur. */
.countdown {
  position: fixed;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px 8px 14px;
  border-radius: 12px;
  background: #171717;
  color: #ffffff;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  /* Liseré clair : lisible aussi sur un bandeau ou un pied de page sombre. */
  box-shadow: var(--st-shadow-float), 0 0 0 1px rgba(255, 255, 255, 0.18);
  pointer-events: none;
  animation: st-rise 0.3s var(--st-ease) both;
}
/* Le pointeur s'approche : le décompte passe au bord opposé. */
.countdown.flip.pos-bottom-right, .countdown.flip.pos-bottom-left { bottom: auto; top: var(--st-y); }
.countdown.flip.pos-top-right, .countdown.flip.pos-top-left { top: auto; bottom: var(--st-y); }
.countdown-ring {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--st-ai-a), var(--st-ai-b));
  box-shadow: 0 0 0 4px var(--st-accent-ring), 0 0 10px var(--st-ai-glow);
  animation: st-pulse 1s ease-in-out infinite;
}
.countdown kbd {
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 6px;
  font-family: inherit;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.72);
}
.spinner {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: conic-gradient(from 90deg, transparent 12%, currentColor);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px));
  animation: st-spin 0.8s linear infinite;
}

/* Boutons -------------------------------------------------------------------- */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 40px;
  padding: 0 14px;
  border: 0;
  border-radius: var(--st-control-radius);
  background: var(--st-bg);
  color: var(--st-muted);
  font-weight: 500;
  box-shadow: 0 0 0 1px var(--st-border) inset, var(--st-shadow-xs);
  transition: background-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, transform 0.15s var(--st-ease);
}
.btn:hover { background: var(--st-weak); color: var(--st-fg); box-shadow: none; }
.btn:active { transform: scale(0.98); }
.btn:focus-visible { outline: none; color: var(--st-fg); box-shadow: var(--st-focus); }
.btn.primary {
  background:
    linear-gradient(110deg, transparent 38%, rgba(255, 255, 255, 0.28) 50%, transparent 62%) 160% 0 / 250% 100% no-repeat,
    var(--st-gloss),
    var(--st-accent);
  color: var(--st-on-accent);
  box-shadow: var(--st-raised);
  transition: background-color 0.2s ease, background-position 0.7s var(--st-ease), color 0.2s ease, box-shadow 0.2s ease, transform 0.15s var(--st-ease);
}
.btn.primary:hover { background-color: var(--st-accent-hover); background-position: -60% 0, 0 0, 0 0; box-shadow: var(--st-raised-hover); }
/* Envoi en cours : la couleur principale et ses teintes voisines défilent dans le bouton. */
.btn.primary[aria-busy="true"] {
  background: linear-gradient(110deg, var(--st-ai-a) 20%, color-mix(in oklab, var(--st-ai-a) 55%, var(--st-ai-b)) 40%, color-mix(in oklab, var(--st-ai-a) 55%, var(--st-ai-c)) 60%, var(--st-ai-a) 80%) 0 0 / 200% 100%;
  opacity: 1;
  animation: st-flow 1.6s linear infinite;
}
.btn.primary:focus-visible { color: var(--st-on-accent); box-shadow: 0 0 0 2px var(--st-bg), 0 0 0 4px var(--st-accent-text); }
.btn:disabled { cursor: progress; opacity: 0.75; transform: none; }
.btn svg { width: 16px; height: 16px; flex-shrink: 0; }
.btn.small { height: 32px; padding: 0 10px; border-radius: 8px; font-size: 13px; }
.btn.ghost { background: transparent; box-shadow: none; color: var(--st-muted); }
.btn.ghost:hover { background: var(--st-weak); color: var(--st-fg); }

.icon-btn {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--st-muted);
  transition: background-color 0.2s ease, color 0.2s ease, transform 0.2s var(--st-ease);
}
.icon-btn:hover { background: var(--st-weak); color: var(--st-fg); }
.icon-btn:active { transform: scale(0.92); }
.icon-btn svg { width: 18px; height: 18px; transition: transform 0.35s var(--st-spring); }
.icon-btn:hover svg { transform: scale(1.12); }
.icon-btn[data-motion="close"]:hover svg { transform: rotate(90deg); }
.icon-btn[data-motion="back"]:hover svg { transform: translateX(-3px); }

/* Fenêtre -------------------------------------------------------------------- */
.backdrop {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 16px;
  background: var(--st-overlay);
  -webkit-backdrop-filter: blur(var(--st-blur));
  backdrop-filter: blur(var(--st-blur));
  animation: st-fade 0.2s ease both;
}
.dialog {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  border-radius: var(--st-radius);
  background: var(--st-bg);
  box-shadow: var(--st-shadow);
  animation: st-dialog-in 0.5s var(--st-ease) both;
}
.backdrop.leaving { pointer-events: none; animation: st-fade-out 0.18s ease both; }
.backdrop.leaving .dialog { animation: st-dialog-out 0.18s ease both; }
.dialog header {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 16px 16px 20px;
  border-bottom: 1px solid var(--st-border);
}
.dialog .badge {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--st-bg);
  color: var(--st-muted);
  box-shadow: 0 0 0 1px var(--st-border) inset, var(--st-shadow-xs);
}
.dialog .badge svg { width: 18px; height: 18px; }
.dialog .badge { position: relative; }
.dialog .badge::before {
  content: "";
  position: absolute;
  inset: 0;
  padding: 1.5px;
  border-radius: 50%;
  /* Un arc bleu qui tourne sur le cercle gris. */
  background: conic-gradient(transparent 45%, var(--st-ai-c), var(--st-ai-a));
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  animation: st-spin 5s linear infinite;
}
/* Ligne dégradée sous l'en-tête, pendant un envoi. */
.dialog header::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 1.5px;
  background: var(--st-ai-gradient) 0 0 / 200% 100%;
  opacity: 0;
  transition: opacity 0.3s ease;
  animation: st-flow 6s linear infinite;
}
.dialog:has([aria-busy="true"]) header::after { opacity: 1; animation-duration: 1.2s; }
.dialog .heading { flex: 1; min-width: 0; animation: st-slide-right 0.5s var(--st-ease) 0.1s both; }
.dialog h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; letter-spacing: -0.011em; }
.dialog .subtitle { margin: 0; font-size: 13px; color: var(--st-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dialog form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: 20px;
  overflow-x: hidden;
  overflow-y: auto;
}
/* Les blocs du formulaire arrivent l'un après l'autre. */
.body > * { animation: st-rise 0.45s var(--st-ease) both; }
.body > :nth-child(2) { animation-delay: 40ms; }
.body > :nth-child(3) { animation-delay: 80ms; }
.body > :nth-child(4) { animation-delay: 120ms; }
.body > :nth-child(5) { animation-delay: 160ms; }
.body > :nth-child(6) { animation-delay: 200ms; }
.body > :nth-child(n + 7) { animation-delay: 240ms; }

/* Formulaire : la capture à gauche, le retour à décrire à droite. Une colonne sur un écran étroit. */
.dialog.report { transition: width 0.35s var(--st-ease); }
.columns { display: grid; flex: 1; grid-template-columns: minmax(0, 1fr); min-height: 0; overflow-x: hidden; overflow-y: auto; }
/* flex et non grid : un bloc qui s'ouvre ou se ferme (reveal, dom.ts) emporte aussi son espacement. */
.fields { display: flex; flex-direction: column; gap: 18px; min-width: 0; padding: 20px; }
.fields > * { flex-shrink: 0; min-width: 0; }
.fields > * { animation: st-rise 0.5s var(--st-ease) 0.08s both; }
.fields > :nth-child(2) { animation-delay: 125ms; }
.fields > :nth-child(3) { animation-delay: 170ms; }
.fields > :nth-child(4) { animation-delay: 215ms; }
.fields > :nth-child(5) { animation-delay: 260ms; }
.fields > :nth-child(n + 6) { animation-delay: 305ms; }

.preview { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.preview img {
  display: block;
  justify-self: center;
  max-width: 100%;
  max-height: min(200px, 28dvh);
  border-radius: 10px;
  box-shadow: 0 0 0 1px var(--st-border), 0 8px 20px -10px rgba(14, 18, 27, 0.35);
  cursor: pointer;
  /* La capture se révèle comme une photo. */
  animation: st-develop 0.7s var(--st-ease) both;
  transition: transform 0.35s var(--st-ease), box-shadow 0.35s ease;
}
.preview img:hover { transform: scale(1.01); box-shadow: 0 0 0 1px var(--st-border), 0 16px 32px -12px rgba(14, 18, 27, 0.4); }
.preview-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 13px;
  color: var(--st-muted);
}
.preview-meta > svg { flex-shrink: 0; width: 16px; height: 16px; }
.preview-meta > span { flex: 1; min-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.preview-actions { display: flex; flex-wrap: wrap; gap: 4px; }
/* Bouton réduit à son icône : le texte reste pour les lecteurs d'écran, et dans l'infobulle. */
.btn.icon-only { width: 32px; padding: 0; }
.btn.icon-only > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.captures .btn.ghost:not(.danger):hover { background: color-mix(in srgb, var(--st-fg) 7%, transparent); }
.btn.annotate { color: var(--st-accent-text); box-shadow: 0 0 0 1px var(--st-accent-ring) inset; }
.btn.annotate:hover { background: var(--st-accent-soft); color: var(--st-accent-text); }
.btn.danger:hover { background: color-mix(in srgb, var(--st-danger) 9%, transparent); color: var(--st-danger-text); }

/* Captures multiples ---------------------------------------------------------- */
.captures {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--st-border);
  background: var(--st-weak);
}
.shots { display: flex; gap: 8px; overflow-x: auto; padding: 3px; margin: -3px; }
.shot {
  position: relative;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
  width: 76px;
  height: 54px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  overflow: hidden;
  background: var(--st-weak);
  color: var(--st-soft);
  box-shadow: 0 0 0 1px var(--st-border) inset;
  transition: box-shadow 0.2s ease, transform 0.15s var(--st-ease);
}
.shot:hover { transform: translateY(-2px); }
.shot:active { transform: scale(0.96); }
.shot img { width: 100%; height: 100%; object-fit: cover; }
.shot svg { width: 20px; height: 20px; }
.shot[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--st-accent-text); }
.shot-num {
  position: absolute;
  left: 4px;
  bottom: 4px;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: rgba(23, 23, 23, 0.8);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  text-align: center;
}
.preview.empty { margin: 0; font-size: 13px; color: var(--st-muted); }
.preview-note { margin: 0; padding: 28px 12px; font-size: 13px; color: var(--st-muted); text-align: center; }
.preview-note { border-radius: 8px; background: var(--st-bg); box-shadow: 0 0 0 1px var(--st-border) inset; }
.input.caption { min-height: 36px; padding: 7px 10px; font-size: 13px; }
.captures-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font-size: 12px; color: var(--st-muted); }
.btn.add { background: transparent; color: var(--st-accent-text); box-shadow: none; border: 1px dashed color-mix(in srgb, var(--st-accent-text) 45%, transparent); }
.btn.add:not([aria-disabled="true"]):hover { background: var(--st-accent-soft); color: var(--st-accent-text); border-style: solid; }
.btn.add[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; transform: none; }
.field-note { display: block; margin-top: 6px; font-size: 12px; color: var(--st-muted); }

fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
legend, label.field > span { display: block; margin-bottom: 6px; padding: 0; font-size: 14px; font-weight: 500; color: var(--st-fg); }
.choices { display: flex; flex-wrap: wrap; gap: 8px; }
.choice { position: relative; }
.choice input { position: absolute; opacity: 0; pointer-events: none; }
.choice span {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 12px;
  border-radius: 8px;
  background: var(--st-bg);
  color: var(--st-muted);
  font-size: 13px;
  font-weight: 500;
  box-shadow: 0 0 0 1px var(--st-border) inset, var(--st-shadow-xs);
  cursor: pointer;
  user-select: none;
  transition: background-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, transform 0.15s var(--st-ease);
}
.choice span:hover { background: var(--st-weak); color: var(--st-fg); }
.choice span:active { transform: scale(0.96); }
.choice input:checked + span { animation: st-bump 0.4s var(--st-spring); }
.choice:hover .severity-dot { animation: st-bump 0.4s var(--st-spring); }
.choice input:checked + span {
  background: var(--st-accent-soft);
  color: var(--st-accent-text);
  box-shadow: 0 0 0 1.5px var(--st-accent) inset;
}
/* Même halo que les champs : un second contour plein se confondait avec celui du choix coché. */
.choice input:focus-visible + span { box-shadow: 0 0 0 1.5px var(--st-accent-text) inset, 0 0 0 2px var(--st-bg), 0 0 0 4px var(--st-accent-ring); }
.choices.types { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); }
.types .choice span { flex-direction: column; justify-content: center; gap: 6px; width: 100%; height: 100%; min-height: 64px; padding: 10px 6px; border-radius: 12px; text-align: center; }
.types .choice svg { width: 20px; height: 20px; transition: transform 0.3s var(--st-ease); }
.types .choice:hover svg { transform: translateY(-2px); }
.types .choice input:checked + span svg { transform: scale(1.12); }
/* Au choix, chaque type a son geste : le bug gigote, l'étincelle tourne, l'ampoule s'allume, la question penche. */
.types .choice { animation: st-pop 0.5s var(--st-spring) 0.14s both; }
.types .choice:nth-of-type(2) { animation-delay: 0.19s; }
.types .choice:nth-of-type(3) { animation-delay: 0.24s; }
.types .choice:nth-of-type(n + 4) { animation-delay: 0.29s; }
.types .choice input[value="bug"]:checked + span svg { animation: st-wiggle 0.6s ease; }
.types .choice input[value="improvement"]:checked + span svg { animation: st-twirl 0.8s var(--st-ease); }
.types .choice input[value="idea"]:checked + span svg { animation: st-light 0.8s ease; }
.types .choice input[value="question"]:checked + span svg { animation: st-tilt 0.7s ease; }
/* Une couleur par type connu, comme des indicateurs. */
.types .choice input[value="bug"] + span svg { color: var(--st-danger); }
.types .choice input[value="improvement"] + span svg { color: var(--st-feature); }
.types .choice input[value="idea"] + span svg { color: var(--st-warning); }
.types .choice input[value="question"] + span svg { color: var(--st-accent); }
.severity-dot { width: 8px; height: 8px; margin-right: 8px; border-radius: 50%; background: var(--st-soft); }
.severity-dot.blocking { background: var(--st-danger); }
.severity-dot.major { background: var(--st-warning); }

label.field { display: block; }
.input {
  display: block;
  width: 100%;
  min-height: 40px;
  padding: 9px 12px;
  border: 0;
  border-radius: var(--st-control-radius);
  background: var(--st-bg);
  color: var(--st-fg);
  outline: none;
  box-shadow: 0 0 0 1px var(--st-border) inset, var(--st-shadow-xs);
  transition: background-color 0.2s ease, box-shadow 0.2s ease;
}
.input::placeholder { color: var(--st-soft); transition: color 0.2s ease; }
.input:hover:not(:focus) { background: var(--st-weak); box-shadow: 0 0 0 1px var(--st-border) inset; }
.input:hover::placeholder, .input:focus::placeholder { color: var(--st-muted); }
.input:focus { box-shadow: var(--st-focus); }
.input[aria-invalid="true"] { box-shadow: 0 0 0 1px var(--st-danger) inset, 0 0 0 2px var(--st-bg), 0 0 0 4px color-mix(in srgb, var(--st-danger) 16%, transparent); }
.input.title { font-size: 15px; font-weight: 500; }
.input.title::placeholder { font-weight: 400; }
/* Le champ grandit avec le texte là où le navigateur sait le faire ; ailleurs, on l'étire à la main. */
textarea.input { border-radius: calc(var(--st-control-radius) + 2px); min-height: 96px; max-height: 320px; resize: vertical; field-sizing: content; }
.row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
@media (max-width: 480px) { .row { grid-template-columns: minmax(0, 1fr); } }
/* Écran tactile sans clavier : le raccourci Échap n'a pas lieu d'être affiché. */
@media (hover: none) and (pointer: coarse) { .hint kbd, .countdown kbd { display: none; } }

.check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--st-muted); cursor: pointer; transition: color 0.2s ease; }
.check:hover { color: var(--st-fg); }
.check input {
  appearance: none; -webkit-appearance: none; display: grid; place-items: center; flex-shrink: 0; width: 18px; height: 18px; margin: 0; border-radius: 6px;
  background: var(--st-bg); box-shadow: 0 0 0 1.5px var(--st-border-strong) inset; cursor: pointer;
  transition: background-color 0.2s ease, box-shadow 0.2s ease, transform 0.3s var(--st-spring);
}
.check:hover input { box-shadow: 0 0 0 1.5px var(--st-accent) inset; }
.check:active input { transform: scale(0.86); }
.check input:checked { background: var(--st-accent); box-shadow: var(--st-raised); animation: st-bump 0.45s var(--st-spring); }
/* La coche se trace de gauche à droite, et s'efface dans l'autre sens. */
.check input::before {
  content: ""; width: 12px; height: 12px; background: var(--st-on-accent);
  clip-path: polygon(14% 47%, 4% 58%, 38% 88%, 97% 24%, 86% 13%, 37% 67%);
  -webkit-mask: linear-gradient(90deg, #000 50%, transparent 50%) 100% 0 / 200% 100%; mask: linear-gradient(90deg, #000 50%, transparent 50%) 100% 0 / 200% 100%;
  transition: -webkit-mask-position 0.32s var(--st-ease), mask-position 0.32s var(--st-ease);
}
.check input:checked::before { -webkit-mask-position: 0 0; mask-position: 0 0; }
@media (forced-colors: active) { .check input { appearance: auto; -webkit-appearance: auto; } .check input::before { display: none; } }

/* Ce qui est joint : étapes, console, requêtes */
.attach { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.log-toggle { display: inline-flex; align-items: center; gap: 2px; height: 28px; padding: 0 4px 0 8px; border: 0; border-radius: 8px; background: transparent; color: var(--st-accent-text); font-size: 13px; font-weight: 500; transition: background-color 0.2s ease; }
.log-toggle:hover { background: var(--st-accent-soft); }
.log-toggle svg { width: 16px; height: 16px; transform: rotate(180deg); transition: transform 0.35s var(--st-spring); }
.log-toggle[aria-expanded="true"] svg { transform: none; }
.logs { flex-shrink: 0; max-height: min(260px, 36dvh); padding: 14px 20px; overflow-y: auto; border-top: 1px solid var(--st-border); background: var(--st-weak); transition: opacity 0.25s ease; }
.logs:focus-visible { outline-offset: -2px; }
.logs.off > * { opacity: 0.45; }
.logs section + section { margin-top: 14px; }
.logs h3 { display: flex; align-items: center; gap: 6px; margin: 0 0 6px; color: var(--st-fg); font-size: 13px; font-weight: 500; }
.log-count { min-width: 18px; padding: 0 5px; border-radius: 5px; background: var(--st-border); color: var(--st-muted); font-size: 11px; line-height: 18px; text-align: center; }
.logs ol { margin: 0; padding: 0; list-style: none; }
.log { display: grid; grid-template-columns: 76px minmax(0, 1fr) auto; align-items: baseline; gap: 10px; padding: 5px 0; border-top: 1px solid var(--st-border); font-size: 13px; animation: st-rise 0.35s var(--st-ease) both; }
.log:nth-child(1) { border-top: 0; }
.log:nth-child(2) { animation-delay: 25ms; }
.log:nth-child(3) { animation-delay: 50ms; }
.log:nth-child(4) { animation-delay: 75ms; }
.log:nth-child(n + 5) { animation-delay: 100ms; }
.log-kind { color: var(--st-muted); }
.log.is-error .log-kind { color: var(--st-danger-text); }
.log.is-warn .log-kind { color: var(--st-warning-text); }
.log-text { overflow-wrap: anywhere; }
.log time { color: var(--st-muted); font-size: 12px; font-variant-numeric: tabular-nums; }

.error { margin: 0; color: var(--st-danger-text); font-size: 13px; }
.actions .btn svg { transition: transform 0.3s var(--st-spring); }
.error:not([hidden]) { animation: st-shake 0.4s ease both; }
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  padding: 16px 20px;
  border-top: 1px solid var(--st-border);
}
.actions .btn { min-width: 112px; }
.report .actions { flex-wrap: wrap; align-items: center; padding: 14px 20px; }
.report .actions .error { flex-basis: 100%; }
.report .actions .attach { flex: 1 1 220px; min-width: 0; }
.actions kbd { padding: 0 5px; border-radius: 5px; background: color-mix(in srgb, currentColor 18%, transparent); font-family: inherit; font-size: 11px; line-height: 18px; opacity: 0.85; }
@media (hover: none) and (pointer: coarse) { .actions kbd { display: none; } }
@media (max-width: 480px) {
  .preview img { max-height: 132px; }
  .report .actions .btn { flex: 1; }
  .choices.types { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .types .choice span { flex-direction: row; min-height: 44px; }
}
@media (min-width: 860px) {
  /* Hauteur fixe : ni le type choisi ni un ticket proche trouvé après coup ne font bouger la fenêtre. */
  .dialog.report { width: min(1040px, 100%); height: min(780px, calc(100dvh - 32px)); }
  .report .columns { grid-template-columns: minmax(0, 1.12fr) minmax(0, 1fr); overflow: hidden; }
  .report .columns > * { min-height: 0; overflow-y: auto; scrollbar-gutter: stable; }
  .report .captures { padding: 20px; border-bottom: 0; border-right: 1px solid var(--st-border); }
  .report .preview img { max-height: min(460px, 52dvh); }
  .report .preview-note { display: grid; place-content: center; min-height: 220px; }
  /* Aucune capture : toute la colonne invite à en ajouter une. */
  .report .captures.none { grid-template-rows: minmax(0, 1fr) auto; align-content: stretch; gap: 14px; text-align: center; }
  .none .captures-foot { flex-flow: column; }
  .none .preview.empty { order: 1; }
  .none .btn.add {
    flex: 1;
    flex-direction: column;
    gap: 14px;
    width: 100%;
    min-height: 220px;
    border-width: 1.5px;
    border-radius: 16px;
    font-size: 15px;
    background: radial-gradient(60% 50% at 50% 42%, var(--st-accent-soft), transparent);
  }
  .none .btn.add svg {
    box-sizing: border-box;
    width: 56px;
    height: 56px;
    padding: 16px;
    border-radius: 50%;
    background: var(--st-bg);
    box-shadow: var(--st-shadow-xs), 0 0 0 1px var(--st-border);
    animation: st-float 3.2s ease-in-out infinite;
    transition: transform 0.35s var(--st-spring);
  }
  .none .btn.add:hover svg { transform: scale(1.1) rotate(90deg); }
}

/* Connexion avec l'outil de tickets -------------------------------------------- */
.login-backdrop { z-index: 2; }
.dialog.login { position: relative; align-items: center; gap: 8px; width: min(400px, 100%); padding: 36px 28px 24px; overflow: auto; text-align: center; }
.login .icon-btn { position: absolute; top: 12px; right: 12px; }
.login p { margin: 0; font-size: 14px; line-height: 21px; color: var(--st-muted); text-wrap: pretty; }
.login p.error { margin-top: 8px; font-size: 13px; line-height: 19px; color: var(--st-danger-text); }
.login .btn.primary { width: 100%; margin-top: 16px; }
.login > * { animation: st-rise 0.45s var(--st-ease) both; }
.login > .icon-btn { animation: none; }
.login > h2 { animation-delay: 60ms; }
.login > p { animation-delay: 110ms; }
.login > .btn { animation-delay: 160ms; }
.login-mark {
  position: relative;
  display: grid;
  place-items: center;
  width: 60px;
  height: 60px;
  margin-bottom: 8px;
  border-radius: 50%;
  background: var(--st-accent-soft);
  color: var(--st-accent-text);
}
.login-mark svg { width: 26px; height: 26px; }
.login-mark::before {
  content: "";
  position: absolute;
  inset: -5px;
  padding: 2px;
  border-radius: 50%;
  background: conic-gradient(transparent 40%, var(--st-ai-c), var(--st-ai-a));
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask-composite: exclude;
  animation: st-spin 4s linear infinite;
}
.login:has([aria-busy="true"]) .login-mark::before { animation-duration: 1.1s; }
.reporter-slot { display: contents; }
.reporter-slot > * { animation: st-rise 0.5s var(--st-ease) 0.3s both; }
.account { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 13px; color: var(--st-muted); }
.account svg { flex-shrink: 0; width: 15px; height: 15px; }
.account span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.account .link { flex-shrink: 0; padding: 4px 0; border: 0; background: none; color: var(--st-accent-text); font: inherit; font-weight: 500; cursor: pointer; }
.account .link:hover { text-decoration: underline; }

/* Confirmation ---------------------------------------------------------------- */
.toast {
  position: fixed;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 10px 10px 16px;
  border-radius: 14px;
  background: var(--st-bg);
  box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border);
  animation: st-pop 0.5s var(--st-spring) both;
}
.toast.leaving { animation: st-dialog-out 0.2s ease both; }
.toast.pos-bottom-right, .toast.pos-bottom-left { bottom: calc(var(--st-y) + 56px); }
.toast.pos-top-right, .toast.pos-top-left { top: calc(var(--st-y) + 56px); }
.toast a { color: var(--st-accent-text); font-weight: 500; text-decoration: none; }
.toast a:hover { text-decoration: underline; }
.toast .dot { position: relative; display: grid; place-items: center; flex-shrink: 0; width: 24px; height: 24px; margin-left: -4px; border-radius: 50%; background: color-mix(in srgb, var(--st-success) 18%, transparent); color: var(--st-success-text); animation: st-bump 0.6s var(--st-spring) 0.1s; }
.toast .dot svg { width: 14px; height: 14px; stroke-width: 2.5; }
.toast::before { animation: st-flow 1.4s linear, st-fade-out 0.5s ease 1.1s forwards; }
.toast .dot:not(.pending)::after {
  content: "";
  position: absolute;
  inset: -4px;
  border-radius: 50%;
  background: conic-gradient(var(--st-success), var(--st-ai-c), var(--st-ai-b), var(--st-success));
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px));
  animation: st-burst 0.9s ease-out 0.25s both;
}
/* En file d'attente : point de la couleur principale qui pulse doucement. */
.toast .dot.pending { width: 8px; height: 8px; margin-left: 0; background: var(--st-accent); box-shadow: 0 0 0 4px var(--st-accent-ring); animation: st-pulse 1.6s ease-in-out infinite; }

/* Tickets : pastilles de statut, clés ---------------------------------------- */
.status {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--st-weak);
  color: var(--st-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  box-shadow: 0 0 0 1px var(--st-border) inset;
}
.status-open { color: var(--st-fg); box-shadow: 0 0 0 1px var(--st-border-strong) inset; }
.status-in_progress { background: color-mix(in srgb, var(--st-warning) 10%, var(--st-bg)); color: var(--st-warning-text); box-shadow: none; }
.status-to_validate { background: var(--st-accent-soft); color: var(--st-accent-text); box-shadow: none; }
.status-done { background: color-mix(in srgb, var(--st-success) 13%, var(--st-bg)); color: var(--st-success-text); box-shadow: none; }
.ticket-key {
  flex-shrink: 0;
  padding: 0 6px;
  border-radius: 6px;
  background: var(--st-weak);
  color: var(--st-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 20px;
  box-shadow: 0 0 0 1px var(--st-border) inset;
}
.ticket-link { color: var(--st-accent-text); font-size: 13px; font-weight: 500; text-decoration: none; white-space: nowrap; }
.ticket-link:hover { text-decoration: underline; }

/* Ajouter à un ticket existant ------------------------------------------------- */
.picker { display: flex; flex-direction: column; margin-bottom: -4px; }
.picker-open {
  display: inline-flex; align-items: center; align-self: flex-start; gap: 6px; height: 28px; margin: 0 -8px; padding: 0 8px;
  border: 0; border-radius: 8px; background: transparent; color: var(--st-accent-text); font: inherit; font-size: 13px; font-weight: 500; cursor: pointer;
  transition: background-color 0.2s ease;
}
.picker-open:hover { background: var(--st-accent-soft); }
.picker-open svg { width: 15px; height: 15px; transition: transform 0.35s var(--st-spring); }
.picker-open:hover svg { transform: scale(1.15) rotate(-8deg); }
.finder-field { position: relative; display: flex; align-items: center; }
.finder-field > svg { position: absolute; left: 12px; width: 16px; height: 16px; color: var(--st-muted); pointer-events: none; }
.finder-field .input { padding: 9px 44px 9px 36px; }
.finder-field .icon-btn { position: absolute; right: 4px; }
/* Recherche en cours : la loupe balaie le champ. */
.finder.busy .finder-field > svg { color: var(--st-accent-text); animation: st-search 0.9s ease-in-out infinite; }
@keyframes st-search { 50% { transform: translate(3px, -2px) rotate(14deg); } }
.finder-list { max-height: 232px; margin: 0; padding: 6px 0 0; overflow-y: auto; list-style: none; overscroll-behavior: contain; }
.finder-item {
  display: flex; align-items: center; gap: 8px; padding: 9px 10px; border-radius: 9px; cursor: pointer;
  transition: background-color 0.15s ease; animation: st-rise 0.35s var(--st-ease) both;
}
.finder-item:nth-child(2) { animation-delay: 40ms; }
.finder-item:nth-child(3) { animation-delay: 80ms; }
.finder-item:nth-child(n + 4) { animation-delay: 120ms; }
.finder-item[aria-selected="true"] { background: var(--st-accent-soft); }
.finder-title { flex: 1; min-width: 0; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.finder-note { margin: 0; padding: 6px 2px 0; color: var(--st-muted); font-size: 12px; }
.chosen { display: flex; align-items: center; gap: 12px; padding: 10px 8px 10px 12px; border-radius: 12px; background: var(--st-accent-soft); box-shadow: 0 0 0 1px color-mix(in srgb, var(--st-accent) 35%, transparent) inset; }
.chosen-dot { display: grid; place-items: center; flex-shrink: 0; width: 24px; height: 24px; border-radius: 50%; background: var(--st-accent-text); color: var(--st-bg); animation: st-pop 0.45s var(--st-spring) both; }
.chosen-dot svg { width: 14px; height: 14px; }
.chosen-dot svg path { animation: st-draw 0.5s var(--st-ease) 0.15s backwards; }
.chosen-main { display: grid; flex: 1; gap: 3px; min-width: 0; }
.chosen-label { display: flex; flex-wrap: wrap; gap: 0 8px; color: var(--st-muted); font-size: 12px; }
.chosen-label .ticket-link { font-size: 12px; }
.chosen-ticket { display: flex; align-items: center; gap: 8px; min-width: 0; }
.chosen-title { min-width: 0; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }

/* Envois restants, dans l'en-tête du formulaire. */
.limit { display: inline-flex; align-items: center; flex-shrink: 0; gap: 6px; height: 26px; margin: 0; padding: 0 9px 0 7px; border-radius: 99px; background: var(--st-weak); color: var(--st-muted); font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; cursor: help; animation: st-fade 0.4s ease both; }
.limit i {
  width: 14px; height: 14px; border-radius: 50%; color: var(--st-accent);
  background: conic-gradient(currentColor calc(var(--st-part, 1) * 1turn), color-mix(in srgb, currentColor 22%, transparent) 0);
  -webkit-mask: radial-gradient(circle, transparent 4px, #000 4.5px); mask: radial-gradient(circle, transparent 4px, #000 4.5px);
}
.limit b { display: none; font-weight: 600; }
@media (max-width: 560px) {
  .limit b { display: inline; }
  .limit span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .dialog .btn.primary kbd { display: none; }
}
.limit.low { background: color-mix(in srgb, var(--st-warning) 12%, transparent); color: var(--st-warning-text); }
.limit.low i { color: var(--st-warning); }
.limit.full { background: color-mix(in srgb, var(--st-danger) 12%, transparent); color: var(--st-danger-text); }
.limit.full i { color: var(--st-danger); }

/* Infobulle (tooltip.ts) : couleurs inversées du widget, flèche du côté de l'élément. */
.tooltip {
  position: fixed; z-index: 2147483647; box-sizing: border-box; width: max-content; max-width: min(280px, calc(100vw - 16px)); padding: 4px 10px;
  border-radius: 6px; background: var(--st-fg); color: var(--st-bg); font-size: 14px; font-weight: 400; line-height: 20px; text-align: start;
  text-wrap: pretty; overflow-wrap: break-word; white-space: normal; pointer-events: none; user-select: none;
  box-shadow: 0 12px 24px rgba(14, 18, 27, 0.06), 0 1px 2px rgba(14, 18, 27, 0.03);
  transform-origin: var(--st-tip) 100%; animation: st-tip 0.15s ease-out both;
}
.tooltip i {
  position: absolute; bottom: -4px; left: calc(var(--st-tip) - 4px); width: 8px; height: 8px; border-radius: 0 0 3px; background: inherit;
  transform: rotate(45deg); clip-path: polygon(100% 0, 100% 100%, 0 100%);
}
.tooltip[data-side="bottom"] { --st-tip-from: -8px; transform-origin: var(--st-tip) 0; }
.tooltip[data-side="bottom"] i { top: -4px; bottom: auto; border-radius: 3px 0 0; clip-path: polygon(0 0, 100% 0, 0 100%); }
.tooltip.leaving { animation: st-tip-out 0.12s ease-in both; }
@keyframes st-tip { from { opacity: 0; transform: translateY(var(--st-tip-from, 8px)) scale(0.95); } }
@keyframes st-tip-out { to { opacity: 0; transform: scale(0.95); } }

@keyframes st-fade { from { opacity: 0; } }
@keyframes st-fade-out { to { opacity: 0; } }
@keyframes st-pop { from { opacity: 0; transform: translateY(12px) scale(0.86); } }
@keyframes st-rise { from { opacity: 0; transform: translateY(16px) scale(0.985); } }
@keyframes st-draw { from { stroke-dasharray: 1 2; stroke-dashoffset: 1; } to { stroke-dasharray: 1 2; stroke-dashoffset: 0; } }
@keyframes st-bump { 40% { transform: scale(1.12); } }
@keyframes st-ping { 0% { transform: scale(1); opacity: 0.6; } 70%, 100% { transform: scale(2.6); opacity: 0; } }
@keyframes st-float { 50% { translate: 0 -6px; } }
@keyframes st-scan { from { background-position: 160% 0; } 70%, to { background-position: -60% 0; } }
@keyframes st-slide-right { from { opacity: 0; transform: translateX(-10px); } }
@keyframes st-slide-left { from { opacity: 0; transform: translateX(10px); } }
@keyframes st-develop { from { opacity: 0; filter: blur(10px) saturate(0.3) brightness(1.3); transform: scale(0.96); } }
@keyframes st-wiggle { 20%, 60% { transform: rotate(-14deg) scale(1.16); } 40%, 80% { transform: rotate(14deg) scale(1.16); } }
@keyframes st-twirl { from { transform: rotate(-180deg) scale(0.5); } }
@keyframes st-light { 30% { transform: scale(1.3); filter: drop-shadow(0 0 6px currentColor); } }
@keyframes st-tilt { 30% { transform: rotate(-20deg) scale(1.16); } 60% { transform: rotate(16deg) scale(1.16); } }
@keyframes st-rise-centered { from { opacity: 0; transform: translate(-50%, 8px); } }
@keyframes st-drop { from { opacity: 0; transform: translateY(-8px); } }
@keyframes st-zoom { from { opacity: 0; transform: scale(0.97); } }
@keyframes st-dialog-in { from { opacity: 0; transform: translateY(24px) scale(0.94); } }
@keyframes st-dialog-out { to { opacity: 0; transform: translateY(6px) scale(0.98); } }
@keyframes st-spin { to { transform: rotate(360deg); } }
@keyframes st-pulse { 50% { opacity: 0.45; } }
@keyframes st-flow { to { background-position: -200% 0; } }
@keyframes st-shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
@keyframes st-sheen { from { background-position: 160% 0, 0 0, 0 0; } 12%, to { background-position: -60% 0, 0 0, 0 0; } }
@keyframes st-burst { from { transform: scale(0.6); opacity: 1; } to { transform: scale(2.4); opacity: 0; } }
@keyframes st-shake {
  20%, 60% { transform: translateX(-4px); }
  40%, 80% { transform: translateX(4px); }
}
@media (prefers-reduced-motion: reduce) {
  /* Une seule itération : une animation infinie à 1 ms clignoterait. */
  *, *::before, *::after {
    animation-duration: 1ms !important;
    animation-delay: 0ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
  }
}
`;
