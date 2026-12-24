// Android Back. App² sends it through the page's history and closes the app when no entry is left, so while the app
// is away from its main screen one extra entry is kept: Back removes it, `closeTop` goes one step towards the main
// screen, and the entry is added again if there is still somewhere to go back to.
export function installBack({ isOpen, closeTop }) {
  let guarded = Boolean(history.state?.backGuard), removing = null, scheduled = false;
  // App² counts history entries only from its page-finished hook, which runs after this module: an entry pushed at
  // launch (opened straight into Settings) would be missed, so the first one waits for the hook.
  let waits = 0;
  const uncounted = () => window.AndroidStorage && !window.__app2HistoryTracking && waits < 50;
  function sync() {
    if (removing) return;
    if (isOpen() && !guarded && uncounted()) { waits++; setTimeout(schedule, 100); return; }
    if (isOpen() && !guarded) { guarded = true; history.pushState({ ...history.state, backGuard: true }, ''); }
    else if (!isOpen() && guarded) { guarded = false; removing = setTimeout(removed, 1000); history.back(); }
  }
  function removed() { clearTimeout(removing); removing = null; sync(); }
  // Waits for the current task, so closing one layer and opening another never goes back in between.
  function schedule() { if (!scheduled) { scheduled = true; setTimeout(() => { scheduled = false; sync(); }, 0); } }
  window.addEventListener('popstate', () => {
    if (removing) { removed(); return; }
    if (!guarded) return;
    guarded = false;
    closeTop(); sync();
  });
  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'hidden', 'class'] });
  sync();
}

export const openDialogs = () => [...document.querySelectorAll('dialog[open]')];

// Back on a dialog does what Escape does: its cancel handler may step back or ask before closing.
export function cancelDialog(dialog) {
  if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
}
