// Styles du panneau « Mes retours » : ajoutés au Shadow DOM du widget à la première ouverture du panneau,
// et chargés avec lui (import dynamique). Minifiés au build comme styles.ts. Mêmes variables --st-*.
export const styles = /* css */ `
.dialog.mine h2:focus { outline: none; }
.mine-status { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0; color: var(--st-muted); font-size: 13px; }
.tickets { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.ticket {
  display: grid;
  gap: 6px;
  padding: 12px;
  border-radius: 14px;
  background: var(--st-bg);
  box-shadow: 0 0 0 1px var(--st-border) inset;
  animation: st-rise 0.35s var(--st-ease) both;
}
.ticket:nth-child(2) { animation-delay: 45ms; }
.ticket:nth-child(3) { animation-delay: 90ms; }
.ticket:nth-child(n + 4) { animation-delay: 135ms; }
.ticket.waiting { background: var(--st-accent-soft); box-shadow: 0 0 0 1px color-mix(in srgb, var(--st-accent) 45%, transparent) inset; }
.ticket-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ticket-date { color: var(--st-muted); font-size: 12px; }
.ticket-head .ticket-link { margin-left: auto; }
.ticket-title { margin: 0; overflow-wrap: anywhere; }
.ticket-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
.reopen { display: grid; gap: 8px; }
.reopen:not([hidden]) { animation: st-rise 0.3s var(--st-ease) both; }
.reopen textarea.input { min-height: 72px; }
`;
