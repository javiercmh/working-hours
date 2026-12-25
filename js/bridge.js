// bridge.js — the ONLY file that talks to the Android host or local dev server.
// Platform rules and the full API are in AGENTS.md in this workspace.
//
// On Android, window.AndroidStorage talks directly to Kotlin (filesDir/workspace/).
// When testing on a laptop, it syncs real files with dev_server.py (or falls back to localStorage).

const N = (typeof window !== 'undefined' && window.AndroidStorage) ? window.AndroidStorage : null;

export const isNative = !!N;

// --- Preferences (Android SharedPreferences / Local Dev Prefs) ---

export function savePref(key, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (N) return N.saveState(key, text);
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/__bridge/saveState?key=${encodeURIComponent(key)}`, false);
    xhr.send(text);
    if (xhr.status === 200) return true;
  } catch (_e) {}
  localStorage.setItem(key, text);
  return true;
}

// Note: the native loadState has no optional-argument support — both args are always required.
export function loadPref(key, fallback = '') {
  if (N) return N.loadState(key, fallback);
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `/__bridge/loadState?key=${encodeURIComponent(key)}&fallback=${encodeURIComponent(fallback)}`, false);
    xhr.send();
    if (xhr.status === 200 && xhr.responseText !== '') return xhr.responseText;
  } catch (_e) {}
  const value = localStorage.getItem(key);
  return value === null ? fallback : value;
}

export function removePref(key) {
  if (N) return N.removeState(key);
  localStorage.removeItem(key);
  return true;
}

// --- Files (workspace directory / data/entries.json on disk) ---

export function readFile(name) {
  if (N) return N.readFile(name);
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', `/__bridge/readFile?name=${encodeURIComponent(name)}`, false);
    xhr.send();
    if (xhr.status === 200) return xhr.responseText;
  } catch (_e) {}
  return localStorage.getItem(`file:${name}`) || '';
}

export function writeFile(name, content) {
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2);
  if (N) return N.writeFile(name, text);
  try {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/__bridge/writeFile?name=${encodeURIComponent(name)}`, false);
    xhr.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    xhr.send(text);
    if (xhr.status === 200) return true;
  } catch (_e) {}
  localStorage.setItem(`file:${name}`, text);
  return true;
}

// Binary write. Accepts a bare base64 payload or a full `data:...;base64,...` URL.
export function writeFileBase64(name, base64) {
  if (N) return N.writeFileBase64(name, base64);
  localStorage.setItem(`file:${name}`, base64);
  return true;
}

export function deleteFile(name) {
  if (N) return N.deleteFile(name);
  localStorage.removeItem(`file:${name}`);
  return true;
}

export function listFiles() {
  if (N) {
    try {
      return JSON.parse(N.listFiles());
    } catch (err) {
      console.error('[bridge] Could not parse listFiles():', err);
      return [];
    }
  }
  return Object.keys(localStorage)
    .filter((k) => k.startsWith('file:'))
    .map((k) => ({ name: k.slice(5), size: (localStorage.getItem(k) || '').length, lastModified: Date.now() }));
}

export function storageStats() {
  if (N) {
    try {
      return JSON.parse(N.getStorageStats());
    } catch (err) {
      console.error('[bridge] Could not parse getStorageStats():', err);
    }
  }
  return { usableSpaceBytes: 0, totalSpaceBytes: 0, appFilesCount: 0, appFilesBytes: 0 };
}

// --- Notifications ---

export function hasNotificationPermission() {
  if (N) return N.hasNotificationPermission();
  return 'Notification' in window && Notification.permission === 'granted';
}

// A running timer in the notification shade with a Stop button (App² for Android, level 16+).
export const timerNotification = {
  show(id, sinceMillis, untilMillis, title, stopLabel) {
    if (typeof N?.showTimerNotification !== 'function') return false;
    return N.showTimerNotification(id, String(sinceMillis), String(untilMillis), title, stopLabel);
  },
  // The time Stop was tapped, returned once; null when it was not.
  takeStop(id) {
    return typeof N?.takeTimerStop === 'function' ? Number(N.takeTimerStop(id)) || null : null;
  }
};

export function cancelNotification(id) {
  return N ? N.cancelNotification(id) : false;
}

// Fire-and-forget: the Android dialog is async, so this returns before the user answers.
// Listen for the `app2:notifperm` event on window for the real outcome.
export function requestNotificationPermission() {
  if (N) return N.requestNotificationPermission();
  if ('Notification' in window) {
    Notification.requestPermission().then((result) => {
      window.dispatchEvent(new CustomEvent('app2:notifperm', { detail: { granted: result === 'granted' } }));
    });
  }
  return false;
}

// --- Scheduled notifications ---
// The Android host arms an AlarmManager alarm, so the notification fires even when
// the app is closed. On the dev server / desktop browser there is no such facility,
// so we fall back to an in-page timer that only survives while the tab is open.

const timerFallbacks = new Map();

export const canScheduleWhileClosed = !!(N && typeof N.scheduleNotification === 'function');

/** True when the OS will fire the alarm at the exact minute rather than in a batch window. */
export function schedulesExactly() {
  if (N && typeof N.canScheduleExactNotifications === 'function') {
    return N.canScheduleExactNotifications();
  }
  return false;
}

export function requestExactNotificationPermission() {
  if (N && typeof N.requestExactNotificationPermission === 'function') {
    return N.requestExactNotificationPermission();
  }
  return false;
}

export function scheduleNotification(id, atMillis, title, message) {
  const at = Math.round(atMillis);
  cancelScheduledNotification(id);
  if (at <= Date.now()) return false;

  if (canScheduleWhileClosed) {
    // JS numbers cross the bridge as doubles; the host parses this back to a Long.
    return N.scheduleNotification(id, String(at), title, message);
  }

  const handle = setTimeout(() => {
    timerFallbacks.delete(id);
    notify(title, message);
  }, at - Date.now());
  timerFallbacks.set(id, handle);
  return true;
}

export function cancelScheduledNotification(id) {
  if (timerFallbacks.has(id)) {
    clearTimeout(timerFallbacks.get(id));
    timerFallbacks.delete(id);
  }
  if (N && typeof N.cancelScheduledNotification === 'function') {
    return N.cancelScheduledNotification(id);
  }
  return true;
}

/** True when the host can send the user straight to the OS notification screen. */
export const canOpenNotificationSettings = !!(N && typeof N.openNotificationSettings === 'function');

export function openNotificationSettings() {
  if (canOpenNotificationSettings) return N.openNotificationSettings();
  return false;
}

export function notify(title, message) {
  if (N) return N.showNotification(title, message);
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(title, { body: message });
    return true;
  }
  console.log(`[notify] ${title}: ${message}`);
  return false;
}

// Host-managed settings and update channels (compatible with App² v1.16+ and Chimera).
const SETTINGS = window.AppSettings || null;
const settingsRequests = new Map();
if (SETTINGS) SETTINGS.onmessage = (event) => {
  const raw = event.data;
  let result;
  try { result = JSON.parse(raw); } catch { result = null; }
  if (result && typeof result === 'object' && result.id) {
    const pending = settingsRequests.get(result.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    settingsRequests.delete(result.id);
    if (result.error) {
      const error = new Error(result.error.message || 'Settings request failed.');
      error.code = result.error.code || 'unavailable';
      pending.reject(error);
    } else {
      pending.resolve(result.value);
    }
    return;
  }
  const firstEntry = settingsRequests.entries().next();
  if (!firstEntry.done) {
    const [id, pending] = firstEntry.value;
    clearTimeout(pending.timer);
    settingsRequests.delete(id);
    if (raw === 'unavailable') pending.reject(Object.assign(new Error('Settings are unavailable.'), { code: 'unavailable' }));
    else pending.resolve(true);
  }
};
function settingsCommand(action, options, { timeout = 10000 } = {}) {
  if (!SETTINGS) return Promise.reject(Object.assign(new Error('Host settings require a supported host.'), { code: 'unavailable' }));
  const id = `settings-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = timeout && setTimeout(() => {
      settingsRequests.delete(id);
      reject(Object.assign(new Error('Settings request timed out.'), { code: 'timeout' }));
    }, timeout);
    settingsRequests.set(id, { resolve, reject, timer });
    try { SETTINGS.postMessage(JSON.stringify(options ? { id, action, options } : { id, action })); }
    catch (error) { clearTimeout(timer); settingsRequests.delete(id); reject(error); }
  });
}
export const hostSettings = {
  available: Boolean(SETTINGS),
  status: () => settingsCommand('status'),
  openBackup: (theme) => settingsCommand('backup', theme),
  // Data backup drawn by the app: status().dataBackup === true. exportData() → {saved} | {cancelled};
  // chooseRestore() → {token, files} | {cancelled}; applyRestore(token) reloads the page, after which
  // restoreResult() reports {restored} once.
  exportData: () => settingsCommand('exportData', null, { timeout: 0 }),
  chooseRestore: () => settingsCommand('chooseRestore', null, { timeout: 0 }),
  applyRestore: (token) => settingsCommand('applyRestore', { token }, { timeout: 0 }),
  restoreResult: () => settingsCommand('restoreResult'),
  syncTheme: (theme, followSystem = false) => {
    if (!SETTINGS) return Promise.resolve(false);
    return settingsCommand('theme', { theme, followSystem: Boolean(followSystem) }).catch(() => false);
  }
};

// Updates. open() shows App²'s review; from level 14 (status().review === true) the app can draw it itself.
const UPDATES = window.AppUpdates || null;
const updateRequests = new Map();
if (UPDATES) UPDATES.onmessage = event => {
  let result;
  try { result = JSON.parse(event.data); } catch { return; }
  const pending = updateRequests.get(result.id);
  if (!pending) return;
  clearTimeout(pending.timer);
  updateRequests.delete(result.id);
  if (result.error) {
    pending.reject(Object.assign(new Error(result.error.message || 'Update request failed.'), { code: result.error.code || 'failed' }));
  } else if (pending.action === 'open') pending.resolve(Boolean(result.opened));
  else pending.resolve(result.value ?? null);
};
// Network-paced commands (review, install) wait as long as GitHub and the download take.
function updateCommand(action, options, { timeout = 10000 } = {}) {
  if (!UPDATES) return Promise.reject(new Error('App updates require a supported App² host.'));
  const id = `update-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = timeout ? setTimeout(() => { updateRequests.delete(id); reject(Object.assign(new Error('Update request timed out.'), { code: 'timeout' })); }, timeout) : 0;
    updateRequests.set(id, { action, resolve, reject, timer });
    try { UPDATES.postMessage(JSON.stringify(options ? { id, action, options } : { id, action })); }
    catch (error) { clearTimeout(timer); updateRequests.delete(id); reject(error); }
  });
}
export const updates = {
  available: Boolean(UPDATES),
  // App² hosts before compatibility level 12 expose window.AppUpdates without window.AppSettings
  // and do not answer action: 'status'; resolve null at once instead of waiting for a timeout.
  status: () => {
    if (!UPDATES || !window.AppSettings) return Promise.resolve(null);
    return updateCommand('status');
  },
  open: () => updateCommand('open'),
  // Level 14, when status().review is true: the app draws the review, progress and outcome itself.
  // drawUpdates() once per page load hides App²'s update banner over this app.
  drawUpdates: () => updateCommand('drawUpdates'),
  // -> {status:'up_to_date', version} | {status:'not_linked'} | {status:'available', token, version, installedVersion?,
  //    direction ('newer'|'same'|'older'|'new'|'unknown'), goesBack, source:{owner,repository,branch,channel?},
  //    releaseNotes:[{version, lines}], commits?:{status, subjects, total, behindBy}, otherRepository?,
  //    identityChange?:{publisherFrom?, publisherTo?, sourceFrom?, sourceTo?}, files:{added, changed, removed},
  //    editedFiles, permissions, autoCheck}. Errors: needs_host, offline, rate_limited, repository_not_found,
  //    branch_not_found, ai_active, not_linked, failed.
  review: () => updateCommand('review', null, { timeout: 0 }),
  // Installs the reviewed update; 'app2:update-progress' events report {phase:'download'|'install', fraction}.
  // The page reloads when the files are replaced, usually before this resolves: after loading, result()
  // reports the outcome once ({updated, version}, {error:{code, message}} or {none}).
  install: (token) => updateCommand('install', { token: String(token) }, { timeout: 0 }),
  result: () => updateCommand('result'),
  // App²'s own update: {available:false, installed} | {available:true, version, devBuild?, installed, size?, notes:[{heading, text}]}.
  hostReview: () => updateCommand('hostReview', null, { timeout: 0 }),
  // Downloads it (progress events as above) and opens Android's installer. Resolves {installing:true}.
  installHost: () => updateCommand('installHost', null, { timeout: 0 }),
  setAutoCheck: (enabled) => updateCommand('setAutoCheck', { enabled: Boolean(enabled) })
};
