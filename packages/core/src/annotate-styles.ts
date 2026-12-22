// Styles de l'éditeur d'annotations : ajoutés au Shadow DOM du widget à la première ouverture de l'éditeur,
// et chargés avec lui (import dynamique). Minifiés au build comme styles.ts. Mêmes variables --st-*.
export const styles = /* css */ `
.annotator {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 12px;
  background: rgba(10, 10, 12, 0.86);
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
  animation: st-fade 0.2s ease both;
}
.annotator.leaving { pointer-events: none; animation: st-fade-out 0.18s ease both; }
.annot-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: min(100%, 880px);
  padding: 6px;
  border-radius: 14px;
  background: var(--st-bg);
  color: var(--st-fg);
  box-shadow: var(--st-shadow-float), 0 0 0 1px var(--st-border);
  animation: st-rise 0.35s var(--st-ease) both;
}
.annot-group { display: flex; align-items: center; gap: 2px; }
.annot-bar > * { animation: st-rise 0.4s var(--st-ease) 0.08s both; }
.annot-bar > :nth-child(2) { animation-delay: 0.12s; }
.annot-bar > :nth-child(3) { animation-delay: 0.16s; }
.annot-bar > :nth-child(n + 4) { animation-delay: 0.2s; }
.annot-tool[aria-pressed="true"] svg { animation: st-bump 0.4s var(--st-spring); }
.annot-swatch[aria-pressed="true"]::before { animation: st-bump 0.4s var(--st-spring); }
.annot-sep { width: 1px; height: 20px; margin: 0 2px; background: var(--st-border); }
/* A− / A+ : séparés des couleurs par un filet, seulement quand ils sont là (outil ou texte sélectionné). */
.annot-size { padding-left: 6px; margin-left: 2px; border-left: 1px solid var(--st-border); }
.annot-size:not([hidden]) { animation: st-slide-right 0.3s var(--st-ease) both; }
.annot-spacer { flex: 1; }
.annot-tool {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--st-muted);
  font-size: 13px;
  font-weight: 500;
  transition: background-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease;
}
.annot-tool:hover { background: var(--st-weak); color: var(--st-fg); }
.annot-tool[aria-pressed="true"] { background: var(--st-accent-soft); color: var(--st-accent-text); box-shadow: 0 0 0 1.5px var(--st-accent-text) inset; }
.annot-tool svg { width: 16px; height: 16px; }
.annot-swatch { display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 50%; background: transparent; }
.annot-swatch::before {
  content: "";
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--swatch);
  box-shadow: 0 0 0 1px rgba(14, 18, 27, 0.25) inset;
  transition: transform 0.15s var(--st-ease), box-shadow 0.15s ease;
}
.annot-swatch:hover::before { transform: scale(1.12); }
.annot-swatch[aria-pressed="true"]::before { box-shadow: 0 0 0 2px var(--st-bg), 0 0 0 4px var(--st-fg); }
.annot-bar .icon-btn:not(:disabled) { color: var(--st-fg); }
.annot-bar .icon-btn.danger:not(:disabled):hover { background: color-mix(in oklab, var(--st-danger) 14%, transparent); color: var(--st-danger); }
.annot-bar .icon-btn:disabled { cursor: default; opacity: 0.35; }
.annot-stage { display: grid; place-items: center; flex: 1; width: 100%; min-height: 0; }
.annot-frame { position: relative; animation: st-zoom 0.4s var(--st-ease) both; }
/* Taille posée en JS (fit) : toute la capture visible, sans déformation. */
.annot-canvas {
  display: block;
  max-width: 100%;
  border-radius: 8px;
  background: #ffffff;
  box-shadow: 0 24px 60px -16px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.12);
  cursor: crosshair;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
.annot-canvas[data-tool="text"] { cursor: text; }
.annot-canvas:focus { outline: none; }
.annot-canvas:focus-visible { outline: 2px solid var(--st-accent-text); outline-offset: 3px; }
/* Place réservée dès l'ouverture : la capture ne bouge pas quand l'aide apparaît. */
.annot-hint {
  max-width: min(100%, 880px);
  min-height: 1.4em;
  margin: 0;
  color: rgba(255, 255, 255, 0.8);
  font-size: 12.5px;
  line-height: 1.4;
  text-align: center;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity 0.25s ease, transform 0.25s var(--st-ease);
}
.annot-hint.shown { opacity: 1; transform: none; }
.annot-text {
  position: absolute;
  min-width: 140px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  font-weight: 600;
  line-height: 1.3;
  outline: 2px dashed currentColor;
  outline-offset: 2px;
  text-shadow: 0 0 2px var(--halo, #ffffff), 0 0 2px var(--halo, #ffffff), 0 0 1px var(--halo, #ffffff);
  transform: translateY(-50%);
}
.annot-text::placeholder { color: inherit; opacity: 0.6; }
@media (max-width: 560px) {
  .annot-tool { padding: 0 8px; }
  .annot-tool span { display: none; }
}
`;
