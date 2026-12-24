// app.js — entry point. Boots the Working Hours app and tab navigation.
// Platform rules and the bridge API are in AGENTS.md in this workspace.

import * as store from './store.js';
import * as bridge from './bridge.js';
import * as ui from './ui.js';
import { installBack, openDialogs, cancelDialog } from './back.js';

// --- Tab Navigation ---

export function switchTab(paneName) {
  ui.flushSave(); // Leaving a pane commits whatever was being edited.

  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.pane === paneName));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === `pane-${paneName}`));

  if (paneName === 'today') {
    ui.initTodayEditor();
  } else if (paneName === 'dashboard') {
    ui.renderDashboard();
  } else if (paneName === 'settings') {
    ui.initSettings();
    ui.refreshHostSettings();
  }
  window.scrollTo(0, 0);
}

function initTabs() {
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.onclick = () => switchTab(tab.dataset.pane);
  });
}

// Hide the tab bar only for the on-screen keyboard, not merely because a field has focus.
function initKeyboardHandling() {
  let nativeImeVisible = null;
  let baselineHeight = window.visualViewport?.height || window.innerHeight;
  let baselineWidth = window.innerWidth;
  const viewportHeight = () => window.visualViewport?.height || window.innerHeight;
  const setKeyboardVisible = (visible) => document.body.classList.toggle('kb', visible);

  addEventListener('app2:insets', (e) => {
    if (typeof e.detail?.imeVisible !== 'boolean') return;
    nativeImeVisible = e.detail.imeVisible;
    setKeyboardVisible(nativeImeVisible);
  });

  const updateFromViewport = () => {
    if (nativeImeVisible !== null) return;
    const width = window.innerWidth;
    const height = viewportHeight();
    if (Math.abs(width - baselineWidth) > 80) {
      baselineWidth = width;
      baselineHeight = height;
      setKeyboardVisible(false);
      return;
    }
    const visible = baselineHeight - height > 120;
    setKeyboardVisible(visible);
    if (!visible) baselineHeight = height;
  };

  window.visualViewport?.addEventListener('resize', updateFromViewport);
  addEventListener('resize', updateFromViewport);
  updateFromViewport();
}

// Every way out of a field or out of the app commits pending edits to disk.
// writeFile is synchronous, so these flushes are durable immediately — which is
// what makes the app safe to background, lock, or kill without saving by hand.
function initAutosaveFlushes() {
  addEventListener('focusout', () => ui.flushSave());
  addEventListener('pagehide', () => ui.flushSave());
  addEventListener('blur', () => ui.flushSave());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') ui.flushSave();
  });
}

// Android Back closes the topmost dialog (an edited shift asks first), then returns to Today.
function initBack() {
  const away = () => !document.getElementById('pane-today').classList.contains('active');
  installBack({
    isOpen: () => openDialogs().length > 0 || away(),
    closeTop() {
      const dialog = openDialogs().at(-1);
      if (dialog) cancelDialog(dialog);
      else switchTab('today');
    }
  });
}

// --- Boot ---

store.loadSettings();
ui.applyTheme(store.settings.theme || 'auto');
store.loadEntries();

initTabs();
initBack();
initKeyboardHandling();
initAutosaveFlushes();

ui.setupTrackerEvents();
ui.setupDashboardEvents();
ui.setupSettingsEvents();

ui.initTodayEditor();
ui.initSettings();
ui.refreshHostSettings();
ui.syncReminder(); // Re-arm today's reminder on every launch.

addEventListener('app2:open-settings', () => {
  switchTab('settings');
});
if (window.app2OpenSettingsRequested) {
  window.app2OpenSettingsRequested = false;
  switchTab('settings');
}

console.log(`[Working Hours] Ready — ${store.entries.length} shifts loaded, bridge: ${bridge.isNative ? 'native Android' : 'browser fallback'}.`);
