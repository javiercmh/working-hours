// backup.js — the app's own Backup & restore sheet and restore confirmation. The host supplies the system file pickers
// (hostSettings.exportData / chooseRestore / applyRestore); hosts without them show their own screen.

// restoreResult() rejects with these when there is no outcome to read; any other code is a failed restore.
const NO_RESTORE_RESULT = ['invalid_request', 'unavailable', 'not_visible', 'timeout'];

export function createBackupDialog({ hostSettings, toast, classes, beforeRestore = () => {} }) {
  let dialog = null;
  let sheet = null;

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

  // Icons are static markup, so innerHTML is safe here.
  const icon = (path) => make('span', {
    className: 'backup-icon',
    innerHTML: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`
  });

  function openSheet() {
    if (!sheet) {
      const button = (label, className, path, run) => make('button', { type: 'button', className, onclick: run },
        ...(path ? [icon(path)] : []), label);
      sheet = make('dialog', { className: classes.sheet },
        make('div', { className: classes.sheetBody },
          make('div', { className: classes.handle, ariaHidden: 'true' }),
          make('div', {},
            make('h2', { id: 'backup-sheet-title', textContent: 'Backup & restore' }),
            make('p', { className: 'backup-summary', textContent: 'Save this app’s data to a file, or bring it back from one.' })),
          button('Export data', 'backup-btn backup-export', 'M12 4v11M8 11l4 4 4-4M5 19h14', exportData),
          button('Restore from a file', 'backup-btn backup-restore', 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4', chooseRestore),
          make('p', { className: 'backup-note' },
            icon('M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z'),
            make('span', { textContent: 'The file holds personal data, so keep it private. It doesn’t include the app itself, media, sign-ins or permissions.' })),
          button('Cancel', 'backup-btn backup-cancel', null, () => sheet.close())));
      sheet.setAttribute('aria-labelledby', 'backup-sheet-title');
      sheet.addEventListener('click', (event) => { if (event.target === sheet) sheet.close(); });
      document.body.append(sheet);
    }
    if (!sheet.open) sheet.showModal();
  }

  const failed = (error) => toast(error.message || 'The backup failed.');

  async function exportData() {
    sheet.close();
    try {
      const result = await hostSettings.exportData();
      if (result?.saved) toast('Backup saved.');
    } catch (error) { failed(error); }
  }

  async function chooseRestore() {
    sheet.close();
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
    open: openSheet,
    // The page reloads after a restore, so its outcome is read once on the next load.
    async report() {
      try {
        const result = await hostSettings.restoreResult();
        if (result?.restored) toast('Data restored.');
      } catch (error) {
        if (!NO_RESTORE_RESULT.includes(error.code)) failed(error);
      }
    }
  };
}
