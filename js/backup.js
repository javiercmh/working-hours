// backup.js — the app's own Backup & restore dialog. The host supplies the system file pickers
// (hostSettings.exportData / chooseRestore / applyRestore); hosts without them show their own screen.

export function createBackupDialog({ hostSettings, toast, classes, beforeRestore = () => {} }) {
  let dialog = null;

  const make = (tag, props = {}, ...children) => {
    const element = Object.assign(document.createElement(tag), props);
    element.append(...children);
    return element;
  };

  function show(title, text, actions) {
    if (!dialog) {
      dialog = make('dialog', { className: classes.dialog });
      dialog.setAttribute('aria-labelledby', 'backup-dialog-title');
      dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
      document.body.append(dialog);
    }
    const buttons = actions.map(([label, kind, run]) => make('button', {
      type: 'button', textContent: label, className: classes[kind], onclick: run
    }));
    dialog.replaceChildren(make('div', { className: classes.body },
      make('h2', { id: 'backup-dialog-title', textContent: title }),
      make('p', { textContent: text }),
      make('div', { className: classes.actions }, ...buttons)));
    if (!dialog.open) dialog.showModal();
  }

  const failed = (error) => toast(error.message || 'The backup failed.');

  async function exportData() {
    dialog.close();
    try {
      const result = await hostSettings.exportData();
      if (result?.saved) toast('Backup saved.');
    } catch (error) { failed(error); }
  }

  async function chooseRestore() {
    dialog.close();
    try {
      beforeRestore();
      const result = await hostSettings.chooseRestore();
      if (!result?.token) return;
      show('Replace saved data?', 'This overwrites your current data with the backup and reloads the app.', [
        ['Cancel', 'secondary', () => dialog.close()],
        ['Replace data', 'danger', async () => {
          dialog.close();
          try { await hostSettings.applyRestore(result.token); } catch (error) { failed(error); }
        }]
      ]);
    } catch (error) { failed(error); }
  }

  return {
    open() {
      show('Backup & restore', 'The backup is a JSON file that may contain personal information. Keep it private.', [
        ['Cancel', 'secondary', () => dialog.close()],
        ['Restore data', 'secondary', chooseRestore],
        ['Export data', 'primary', exportData]
      ]);
    },
    // The page reloads after a restore, so its outcome is read once on the next load.
    async report() {
      try {
        const result = await hostSettings.restoreResult();
        if (result?.restored) toast('Data restored.');
      } catch { /* hosts without bridged backup */ }
    }
  };
}
