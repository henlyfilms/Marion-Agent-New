const SHELL = `
:root[data-marion-phone] {
  --marion-phone-ease-ios: cubic-bezier(0.32, 0.72, 0, 1);
  --marion-phone-ease-exit: cubic-bezier(0.4, 0, 1, 1);
  --marion-phone-safe-top: env(safe-area-inset-top, 0px);
  --marion-phone-safe-bottom: env(safe-area-inset-bottom, 0px);
  --marion-phone-safe-left: env(safe-area-inset-left, 0px);
  --marion-phone-safe-right: env(safe-area-inset-right, 0px);
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
:root[data-marion-phone], :root[data-marion-phone] body {
  overflow-x: clip;
  overscroll-behavior: none;
  -webkit-tap-highlight-color: transparent;
}
.marion-phone-sheet {
  position: fixed;
  inset: 0;
  z-index: 2147483000;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  font: 16px/1.45 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  color: var(--marion-text-primary);
}
.marion-phone-sheet-scrim {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--marion-drawer-scrim) 45%, transparent);
  animation: marion-phone-fade-in 280ms var(--marion-phone-ease-ios) both;
}
.marion-phone-sheet-panel {
  position: relative;
  box-sizing: border-box;
  width: min(100%, 520px);
  max-height: calc(100dvh - var(--marion-phone-safe-top) - 24px);
  overflow-y: auto;
  padding: 10px 20px calc(20px + var(--marion-phone-safe-bottom));
  border: 1px solid var(--marion-border-strong);
  border-bottom: 0;
  border-radius: 16px 16px 0 0;
  background: var(--marion-bg-sheet);
  display: flex;
  flex-direction: column;
  gap: 12px;
  animation: marion-phone-sheet-in 460ms var(--marion-phone-ease-ios) both;
}
.marion-phone-sheet.is-closing .marion-phone-sheet-panel {
  animation: marion-phone-sheet-out 260ms var(--marion-phone-ease-exit) both;
}
.marion-phone-sheet.is-closing .marion-phone-sheet-scrim {
  animation: marion-phone-fade-out 260ms var(--marion-phone-ease-exit) both;
}
.marion-phone-sheet-grabber {
  align-self: center;
  width: 36px;
  height: 5px;
  border-radius: 3px;
  background: var(--marion-text-dim);
}
.marion-phone-sheet-title { margin: 4px 0 0; font-size: 20px; line-height: 1.25; font-weight: 650; }
.marion-phone-sheet-body { margin: 0; color: var(--marion-text-secondary); }
.marion-phone-steps { margin: 4px 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
.marion-phone-step { display: flex; align-items: center; gap: 12px; min-height: 44px; }
.marion-phone-step-text { flex: 1; min-width: 0; }
.marion-phone-picture { flex: none; display: inline-flex; width: 40px; height: 40px; color: var(--marion-text-primary); }
.marion-phone-button {
  min-height: 44px;
  width: 100%;
  border-radius: 10px;
  border: 0;
  font: inherit;
  font-weight: 600;
  padding: 10px 14px;
  transition: opacity 110ms var(--marion-phone-ease-ios);
}
.marion-phone-button:active { opacity: 0.86; }
.marion-phone-button:disabled { opacity: 0.6; }
.marion-phone-button.is-primary { background: var(--marion-accent); color: var(--marion-text-on-accent); }
.marion-phone-button.is-quiet { background: var(--marion-bg-control-active); color: var(--marion-text-primary); }
.marion-phone-toast, .marion-phone-connection {
  position: fixed;
  left: 50%;
  z-index: 2147483001;
  box-sizing: border-box;
  max-width: calc(100vw - 24px);
  padding: 10px 14px;
  border: 1px solid var(--marion-border-strong);
  border-radius: 10px;
  background: var(--marion-bg-surface-raised);
  color: var(--marion-text-primary);
  font: 14px/1.4 -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  translate: -50% 0;
}
.marion-phone-toast {
  bottom: calc(16px + var(--marion-phone-safe-bottom) + var(--marion-phone-keyboard-inset, 0px));
  animation: marion-phone-rise 280ms var(--marion-phone-ease-ios) both;
}
.marion-phone-toast.is-leaving { animation: marion-phone-fade-out 240ms var(--marion-phone-ease-exit) both; }
.marion-phone-connection {
  top: calc(8px + var(--marion-phone-safe-top));
  opacity: 0;
  transform: translateY(-8px);
  pointer-events: none;
  transition: opacity 180ms var(--marion-phone-ease-ios), transform 280ms var(--marion-phone-ease-ios);
}
.marion-phone-connection.is-visible { opacity: 1; transform: none; }
@keyframes marion-phone-sheet-in { from { transform: translateY(100%); } to { transform: none; } }
@keyframes marion-phone-sheet-out { from { transform: none; } to { transform: translateY(100%); } }
@keyframes marion-phone-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes marion-phone-fade-out { from { opacity: 1; } to { opacity: 0; } }
@keyframes marion-phone-rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .marion-phone-sheet *, .marion-phone-sheet, .marion-phone-toast, .marion-phone-connection {
    animation-duration: 1ms !important;
    transition-duration: 1ms !important;
  }
}
`;

const APP = `
:root[data-marion-phone] body {
  padding: 0;
  min-height: var(--marion-phone-viewport-height, 100dvh);
}
:root[data-marion-phone] #root {
  box-sizing: border-box;
  height: var(--marion-phone-viewport-height, 100dvh);
  padding-top: var(--marion-phone-safe-top);
  padding-left: var(--marion-phone-safe-left);
  padding-right: var(--marion-phone-safe-right);
  padding-bottom: var(--marion-phone-safe-bottom);
  overflow: clip;
}
:root[data-marion-phone][data-marion-phone-keyboard] #root { padding-bottom: 0; }
:root[data-marion-phone] :is(input, textarea, select, [contenteditable="true"]) { font-size: max(16px, 1em); }
:root[data-marion-phone] { -webkit-tap-highlight-color: transparent; overscroll-behavior-x: none; }
:root[data-marion-phone] .awaiting-replies-item { flex-wrap: wrap; row-gap: 6px; }
:root[data-marion-phone] .awaiting-replies-text { flex: 1 1 0; min-width: min(40%, 9em); }
:root[data-marion-phone] .awaiting-replies-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
:root[data-marion-phone] .awaiting-replies-state { flex: 0 1 auto; min-width: 0; }
:root[data-marion-phone] .awaiting-replies-state-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
:root[data-marion-phone] .awaiting-replies-item > button:first-of-type { margin-inline-start: auto; }
:root[data-marion-phone] .simple-shell { padding-inline: 0; }
:root[data-marion-phone] .simple-shell > :is(.simple-sidebar, .simple-main) { padding-top: 0; padding-bottom: 0; }
:root[data-marion-phone] .simple-shell > .simple-main { position: relative; }
:root[data-marion-phone-nav="push"] .simple-shell.simple-shell-mobile-chat > .simple-main {
  animation: marion-phone-push-in 420ms var(--marion-phone-ease-ios) both;
}
:root[data-marion-phone-nav="pop"] .simple-shell:not(.simple-shell-mobile-chat) > .simple-sidebar {
  animation: marion-phone-pop-in 380ms var(--marion-phone-ease-ios) both;
}
@keyframes marion-phone-push-in { from { transform: translateX(100%); } to { transform: none; } }
@keyframes marion-phone-pop-in { from { transform: translateX(-28%); opacity: 0.7; } to { transform: none; opacity: 1; } }
@media (max-width: 720px) {
  :root[data-marion-phone] .settings-page[data-phone-view="list"] { grid-template-rows: minmax(0, 1fr); }
  :root[data-marion-phone] .settings-page[data-phone-view="list"] > :is(.settings-page-content, .settings-page-path-row) { display: none; }
  :root[data-marion-phone] .settings-page[data-phone-view="list"] > .settings-page-nav { border-bottom: 0; }
  :root[data-marion-phone] .settings-page[data-phone-view] :is(.settings-page-sections, .settings-page-results) { max-height: none; }
  :root[data-marion-phone] .settings-page[data-phone-view="list"] .settings-modal-nav {
    flex-direction: column;
    overflow-x: visible;
  }
  :root[data-marion-phone] .settings-page[data-phone-view="list"] .settings-modal-nav-item {
    width: 100%;
    min-height: 44px;
    flex: none;
  }
  :root[data-marion-phone] .settings-page[data-phone-view="list"] .settings-modal-nav-heading { display: block; }
  :root[data-marion-phone] .settings-page[data-phone-view="detail"] > .settings-page-nav { display: none; }
  :root[data-marion-phone] .settings-page[data-phone-view="detail"] > .settings-page-phone-back {
    grid-column: 1;
    grid-row: 1;
    justify-self: start;
    align-self: start;
    min-height: 44px;
    margin: var(--marion-space-2) 0 0 var(--marion-space-1);
  }
  :root[data-marion-phone] .settings-page[data-phone-view="detail"] > .settings-page-content {
    animation: marion-phone-push-in 420ms var(--marion-phone-ease-ios) both;
  }
  :root[data-marion-phone] .settings-page[data-phone-view="list"][data-phone-returned] > .settings-page-nav {
    animation: marion-phone-pop-in 380ms var(--marion-phone-ease-ios) both;
  }
}
@media (prefers-reduced-motion: reduce) {
  :root[data-marion-phone-nav] .simple-shell > :is(.simple-main, .simple-sidebar) { animation: none; }
  :root[data-marion-phone] .settings-page[data-phone-view] > :is(.settings-page-content, .settings-page-nav) { animation: none; }
}
:root[data-marion-phone] .simple-shell .simple-mobile-topbar {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 30;
  padding: 4px;
  pointer-events: none;
}
:root[data-marion-phone] .simple-shell .simple-mobile-topbar > * { pointer-events: auto; }
:root[data-marion-phone] .simple-shell .simple-main .page-header-back { display: none; }
:root[data-marion-phone] .simple-shell .simple-main .page-header {
  min-height: 52px;
  padding-top: 8px;
  padding-inline-start: 52px;
}
:root[data-marion-phone] .simple-shell .simple-main .tasks-page-column > .page-header { padding-inline-start: 28px; padding-bottom: 8px; }
:root[data-marion-phone] .simple-shell .simple-main .page-header-identity { min-height: 36px; align-items: center; }
:root[data-marion-phone] .agent-usage-controls {
  flex-wrap: wrap;
  justify-content: flex-start;
  margin-inline: -36px 0;
  width: calc(100% + 36px);
  max-width: none;
}
:root[data-marion-phone] .agent-usage-controls > .usage-machine-trigger { display: none; }
:root[data-marion-phone] .usage-crumbs .usage-crumb-separator { display: none; }
:root[data-marion-phone] .usage-crumbs { gap: 4px 12px; }
:root[data-marion-phone] .sessions-kinds {
  max-width: 100%;
  overflow-x: auto;
  scrollbar-width: none;
}
:root[data-marion-phone] .sessions-kinds::-webkit-scrollbar { display: none; }
:root[data-marion-phone] .sessions-toolbar > :has(> .sessions-kinds) { min-width: 0; max-width: 100%; }
:root[data-marion-phone] .sessions-kinds > * { flex: none; }
@media (max-width: 375px) {
  :root[data-marion-phone] .sessions-toolbar > :has(> .sessions-kinds),
  :root[data-marion-phone] .sessions-kinds { width: 100%; }
  :root[data-marion-phone] .sessions-kinds > .ui-sliding-tabs-trigger { flex: 1 0 auto; padding-inline: var(--marion-space-1); }
}
:root[data-marion-phone] .tasks-page-empty-board { opacity: 0.9; }
:root[data-marion-phone] .conversation-panel { min-width: 0; max-width: 100%; }
:root[data-marion-phone] .conversation-panel.side-panel-docked { padding-inline-end: 0; }
:root[data-marion-phone] .conversation-panel.side-panel-docked > :is(.side-panel-header, .browser-panel, .settings-panel, .side-splits) {
  width: 100%;
  max-width: 100%;
}
:root[data-marion-phone] .conversation-panel.side-panel-docked > .side-panel-header {
  min-height: 52px;
  padding-inline: 52px 12px;
  align-items: center;
  background: var(--marion-bg-canvas);
}
:root[data-marion-phone] .conversation-panel.side-panel-docked > .side-panel-header > :is(.side-panel-add, .side-panel-actions) { display: none; }
:root[data-marion-phone] .conversation-panel.side-panel-docked .side-panel-tab-close { display: none; }
:root[data-marion-phone] .conversation-panel.side-panel-docked .side-panel-tab { background: transparent; box-shadow: none; }
:root[data-marion-phone] .conversation-panel.side-panel-docked .side-panel-tab-select { padding-inline: 4px; font-weight: 600; pointer-events: none; }
:root[data-marion-phone] .conversation-panel.side-panel-docked .side-panel-header .tab-shape { display: none; }
:root[data-marion-phone] .message-code-heading { min-width: 0; overflow: hidden; }
:root[data-marion-phone] .message-code-actions .message-code-copy > span:last-child:not(.message-code-copy-icons) {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
:root[data-marion-phone] .trace { --trace-name-width: 56cqw; --trace-label-room: 48px; }
:root[data-marion-phone] :is(.trace-search-kbd, .trace-replay, .trace-slowest) { display: none; }
:root[data-marion-phone] .conversation-panel.side-panel-docked > .conversation-header { visibility: hidden; }
:root[data-marion-phone] .simple-settings-backdrop {
  position: fixed;
  inset: 0;
  padding: var(--marion-phone-safe-top) 0 0;
  align-items: stretch;
}
:root[data-marion-phone] .simple-settings-modal {
  width: 100%;
  height: auto;
  flex: 1 1 auto;
  border-radius: 14px 14px 0 0;
  border-bottom: 0;
  padding-bottom: var(--marion-phone-safe-bottom);
  animation: marion-phone-sheet-in 460ms var(--marion-phone-ease-ios) both;
}
:root[data-marion-phone] .simple-settings-backdrop[data-closing] .simple-settings-modal {
  animation: marion-phone-sheet-out 260ms var(--marion-phone-ease-exit) both;
}
@media (max-width: 720px) {
  :root[data-marion-phone] .simple-settings-modal-body > .settings-page { grid-template-columns: minmax(0, 1fr); }
}
@media (min-width: 721px) {
  :root[data-marion-phone] .settings-page > .settings-page-phone-back { display: none; }
}
:root[data-marion-phone] .simple-settings-modal-header { min-height: 52px; padding-inline: 12px; }
:root[data-marion-phone] .message-stack { grid-template-columns: minmax(0, auto); }
:root[data-marion-phone] .message-stack > * { min-width: 0; max-width: 100%; }
:root[data-marion-phone] .message-reply-context { max-width: 100%; }
:root[data-marion-phone] .composer-editor-placeholder {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:root[data-marion-phone] .ui-toaster[data-sonner-toaster][data-y-position="top"] {
  top: calc(var(--marion-phone-safe-top) + 56px);
}
@media (hover: none) {
  :root[data-marion-phone] [role="tooltip"] { display: none; }
}
:root[data-marion-phone] .chat-action-marker-content { flex-wrap: wrap; justify-content: center; min-width: 0; white-space: normal; }
:root[data-marion-phone] .chat-action-marker-time { min-width: 0; overflow-wrap: anywhere; white-space: normal; }
:root[data-marion-phone] .agent-usage :is(table) { display: block; max-width: 100%; overflow-x: auto; }
:root[data-marion-phone] .agent-routines-settings { min-width: 0; max-width: 100%; }
@media (pointer: coarse) {
  :root[data-marion-phone] :is(button, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="switch"], a[href], summary, select) {
    touch-action: manipulation;
  }
  :root[data-marion-phone] :is([role="menuitem"], [role="option"]) { min-height: 44px; }
  :root[data-marion-phone] .scroll-edges > .scroll-edges-edge { display: none; }
  :where(:root[data-marion-phone] :is(button, [role="button"]):is([data-size^="icon"], [aria-label]:has(> svg):not(:has(> :not(svg, .sr-only))))) { position: relative; }
  :where(:root[data-marion-phone] :is(button, [role="button"]):is([data-size^="icon"], [aria-label]:has(> svg):not(:has(> :not(svg, .sr-only)))))::after {
    content: "";
    position: absolute;
    inset: min(0px, calc((100% - 44px) / 2));
  }
  :root[data-marion-phone] :is([role="menu"], [role="listbox"], [role="dialog"]:not(.simple-settings-modal, .marion-phone-sheet)) {
    max-width: calc(100vw - 16px);
  }
}
`;

export const PHONE_SHELL_STYLES = `${SHELL}${APP}`;
