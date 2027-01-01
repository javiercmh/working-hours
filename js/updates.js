// updates.js — the app's own update sheet and banner. The host supplies the calls (window.AppUpdates through
// bridge.js); this page draws the review, the progress and the outcome. Hosts that cannot (status().review is not
// true) show their own screen through updates.open(). The same file ships in every app built from the starter.
//
// An update has two halves: the files (this page reloads) and the app package (Android replaces the app and closes
// it). The files go first, and what is left is kept in localStorage, which survives both.

const PENDING = 'app2:update-pending';
const DISMISSED = 'app2:update-dismissed';
const MAX_RESUMES = 2;
const REFRESH_ICON = 'M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7';

function failureText(code, step) {
  switch (code) {
    case 'offline': return 'Couldn’t reach the update server. Check your connection.';
    case 'rate_limited': return 'GitHub is limiting update checks right now. Try again later.';
    case 'repository_not_found': case 'branch_not_found': return 'The update source can’t be found anymore.';
    case 'not_linked': return 'This copy isn’t linked to a source, so it can’t check for updates.';
    case 'needs_host': return 'This update needs a newer App². Update App² first.';
    case 'ai_active': return 'Wait until the AI request in progress finishes, then try again.';
    case 'busy': return 'Another update or restore is running. Try again in a moment.';
    case 'changed': case 'expired': return 'The update changed since you checked. Check again.';
    case 'download_failed': return 'The download failed. Try again.';
    case 'no_installer': return 'Android’s installer couldn’t be opened.';
    default: return step === 'install' ? 'The update couldn’t be installed. You still have the version from before.' : 'Couldn’t check for updates. Try again.';
  }
}

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter(child => child || child === 0));
  return node;
}
function button(className, text, onclick) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onclick);
  return node;
}

export function createUpdates({
  updates, name, toast, beforeInstall = () => {}, storage = globalThis.localStorage,
  reload = () => globalThis.location.reload()
}) {
  let drawn = false;
  let sheet, stateLine, metaLine, refresh, body, banner;
  let busy = false, silenced = false, bannerShown = '';
  let review = null, host = null, installed = '', autoCheck = true;
  let fileBox = null, appBox = null, footer = null, filesNeedApp = false;

  const read = key => { try { return storage?.getItem(key); } catch { return null; } };
  const write = (key, value) => {
    try { if (value === null) storage?.removeItem(key); else storage?.setItem(key, value); }
    catch { /* without it nothing is reported or resumed */ }
  };
  const pending = () => { try { return JSON.parse(read(PENDING)) || null; } catch { return null; } };
  const remember = mark => write(PENDING, mark && (mark.target || mark.app || mark.filesAfterApp) ? JSON.stringify(mark) : null);
  const forget = field => { const mark = pending(); if (mark) { delete mark[field]; remember(mark); } };

  // ---- The sheet ----

  function build() {
    sheet = el('dialog', 'update-sheet');
    sheet.setAttribute('aria-labelledby', 'update-title');
    const logo = el('img', 'update-icon');
    logo.src = 'icon.png';
    logo.alt = '';
    logo.onerror = () => logo.remove();
    const title = el('h2', '', name);
    title.id = 'update-title';
    stateLine = el('p', 'update-state');
    stateLine.setAttribute('role', 'status');
    metaLine = el('p', 'update-meta');
    refresh = button('update-refresh', '', () => { if (!busy) check(); });
    refresh.setAttribute('aria-label', 'Check again');
    refresh.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${REFRESH_ICON}"/></svg>`; // static markup
    body = el('div', 'update-body');
    sheet.append(el('div', 'update-panel',
      el('span', 'update-grip'), el('div', 'update-head', logo, el('div', 'update-head-text', title, stateLine, metaLine), refresh), body));
    // Back and Escape wait for a running install; closing the sheet otherwise declines the app half.
    sheet.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    sheet.addEventListener('click', event => { if (event.target === sheet && !busy) sheet.close(); });
    sheet.addEventListener('close', () => {
      if (!busy) forget('app');
      window.dispatchEvent(new Event('app2:updates'));
    });
    document.body.append(sheet);
  }
  function show() {
    if (!sheet) build();
    if (!sheet.open) sheet.showModal();
    silenced = true;
    hideBanner();
  }
  function setState(text, tone = '') {
    stateLine.textContent = text;
    stateLine.className = `update-state ${tone}`.trim();
  }
  function setBusy(on) {
    busy = on;
    refresh.disabled = on;
  }
  const paintMeta = checked => {
    metaLine.textContent = installed ? `Version ${installed}${checked ? ' · checked just now' : ''}` : '';
  };
  function progressBar() {
    const bar = el('progress');
    const label = el('p', 'update-meta');
    const wrap = el('div', 'update-progress', label, bar);
    return {
      wrap,
      set(text, fraction) {
        label.textContent = text;
        if (typeof fraction === 'number') { bar.max = 1; bar.value = fraction; } else bar.removeAttribute('value');
      }
    };
  }
  function row(title, note, onchange) {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = true;
    box.addEventListener('change', onchange);
    return { box, label: el('label', 'update-row', box, el('span', '', el('strong', '', title), el('small', '', note))) };
  }
  const warning = (text, detail) => el('p', 'update-warning', text, detail && el('small', '', detail));
  const hostName = () => (host?.name ? 'App' : 'App²');

  function whatsNew() {
    const nodes = [];
    for (const note of review?.releaseNotes || []) {
      nodes.push(el('h3', '', note.version), el('ul', '', ...note.lines.map(line => el('li', '', line))));
    }
    if (host?.available && host.notes?.length) {
      nodes.push(el('h3', '', `${hostName()} ${host.version}`),
        ...host.notes.map(note => el(note.heading ? 'h4' : 'p', '', note.text)));
    }
    return nodes.length ? el('details', 'update-details', el('summary', '', 'What’s new'), ...nodes) : null;
  }

  function render(problem) {
    fileBox = appBox = null;
    filesNeedApp = problem?.code === 'needs_host';
    installed = review?.installedVersion || review?.version || installed;
    paintMeta(!problem);
    const nodes = [];
    const notLinked = review?.status === 'not_linked';
    if (problem || notLinked) nodes.push(el('p', 'update-error', failureText(problem?.code || 'not_linked', 'check')));
    const available = review?.status === 'available';
    const error = el('p', 'update-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const install = button('update-primary', 'Update', installChecked);
    const actions = el('div', 'update-actions', install);
    footer = { actions, error };
    const risky = available && (review.goesBack || review.identityChange);
    const sync = () => {
      install.disabled = !fileBox?.checked && !appBox?.checked;
      install.textContent = risky && fileBox?.checked ? 'Install anyway' : 'Update';
    };
    if (available) {
      const same = review.version === review.installedVersion;
      const files = row(same ? `Latest changes for ${name}` : `${name} ${review.version}`, 'Instant, no restart', sync);
      fileBox = files.box;
      nodes.push(files.label);
    }
    if (host?.available) {
      const size = host.size ? `${Math.max(1, Math.floor(host.size / (1024 * 1024)))} MB · ` : '';
      const app = row(`${hostName()} ${host.version}`, `${size}installed by Android`, sync);
      appBox = app.box;
      nodes.push(app.label);
    }
    const identity = available && review.identityChange;
    if (identity) {
      nodes.push(warning('This update comes from a different publisher or source than the copy you have. Install it only if you trust it.',
        [identity.publisherFrom && `${identity.publisherFrom} → ${identity.publisherTo}`, identity.sourceFrom && `${identity.sourceFrom} → ${identity.sourceTo}`].filter(Boolean).join(', ')));
    }
    if (available && review.goesBack) nodes.push(warning('This is older than the version you have. Your data stays, but newer features may disappear.'));
    if (available && review.editedFiles?.length) nodes.push(warning('Files you changed yourself are replaced:', review.editedFiles.join(', ')));
    // Inside App², which names no app of its own, an update may rely on the waiting App².
    if (available && host?.available && !host.name) nodes.push(warning(`App² ${host.version} is available. This update may rely on it, so update App² first.`));
    nodes.push(whatsNew());
    const count = [fileBox, appBox].filter(Boolean).length;
    if (count) {
      setState(`${count} update${count > 1 ? 's' : ''} ready`, 'ready');
      sync();
      actions.append(button('update-quiet', 'Not now', () => sheet.close()));
      nodes.push(error, actions);
    } else {
      if (problem || notLinked) setState('');
      else setState('✓ Up to date', 'done');
      const auto = el('input');
      auto.type = 'checkbox';
      auto.checked = autoCheck;
      auto.addEventListener('change', async () => {
        const wanted = auto.checked;
        try { await updates.setAutoCheck(wanted); autoCheck = wanted; }
        catch { auto.checked = !wanted; }
      });
      nodes.push(el('label', 'update-row', auto, el('span', '', el('strong', '', 'Check automatically'), el('small', '', 'Look for updates when the app starts'))),
        el('div', 'update-actions', button('update-quiet', 'Done', () => sheet.close())));
    }
    body.replaceChildren(...nodes.filter(Boolean));
  }

  async function check() {
    setBusy(true);
    setState('Checking for updates…');
    paintMeta(false);
    body.replaceChildren(el('div', 'update-progress', el('progress')));
    let problem = null;
    const [status, files, app] = await Promise.allSettled([updates.status(), updates.review(), updates.hostReview()]);
    if (status.value?.version) installed = status.value.version;
    autoCheck = status.value?.autoCheck !== false;
    review = files.status === 'fulfilled' ? files.value : null;
    host = app.status === 'fulfilled' ? app.value : null;
    problem = files.reason || app.reason || null;
    setBusy(false);
    render(problem);
  }

  async function installChecked() {
    if (busy) return;
    const { actions, error } = footer;
    const files = Boolean(fileBox?.checked), app = Boolean(appBox?.checked);
    if (!files && !app) return;
    error.hidden = true;
    setBusy(true);
    const progress = progressBar();
    let label = files ? 'Downloading…' : 'Downloading the app update…';
    const onProgress = event => progress.set(event.detail?.phase === 'install' ? 'Installing…' : label, event.detail?.fraction);
    progress.set(label);
    window.addEventListener('app2:update-progress', onProgress);
    actions.replaceWith(progress.wrap);
    try {
      if (files) {
        await beforeInstall();
        remember({ target: review.version, app });
        const result = await updates.install(review.token);
        // Current hosts reload by themselves; older standalone ones do not, and the old page can no longer save.
        if (result?.updated) reload();
        else remember(null);
        return;
      }
      remember({ ...pending(), app: true, ...(filesNeedApp && { filesAfterApp: true }) });
      await updates.installHost();
      // Android's installer is open: cancelling it there must not start the update again.
      forget('app');
      setBusy(false);
      sheet.close();
    } catch (failure) {
      forget('target');
      forget('app');
      if (!files) forget('filesAfterApp');
      progress.wrap.replaceWith(actions);
      error.textContent = failureText(failure?.code, 'install');
      error.hidden = false;
    } finally {
      window.removeEventListener('app2:update-progress', onProgress);
      setBusy(false);
    }
  }

  // ---- What an earlier page left to do ----

  // The app half, after the reload the files caused or after the app was closed during its download.
  async function resumeApp(mark) {
    if ((mark.tries || 0) >= MAX_RESUMES) { remember(null); return; }
    remember({ ...mark, tries: (mark.tries || 0) + 1 });
    show();
    await check();
    if (!appBox) { if (host) forget('app'); return; }
    if (fileBox) fileBox.checked = false;
    await installChecked();
  }
  // The files that waited for a newer App². While it is still the old one, review() refuses and they keep waiting.
  async function resumeFiles() {
    let next;
    try { next = await updates.review(); } catch { return; }
    forget('filesAfterApp');
    if (next?.status !== 'available') return;
    show();
    await check();
    // Anything that warns is left for the user to confirm.
    if (!fileBox || review.goesBack || review.identityChange || review.editedFiles?.length) return;
    if (appBox) appBox.checked = false;
    await installChecked();
  }
  async function resume(status) {
    const mark = pending();
    if (!mark) return;
    if (mark.target) {
      const result = await updates.result().catch(() => null);
      // The outcome is held in memory: after a restart only the installed version can tell.
      if (result?.error || (!result?.updated && status?.version !== mark.target)) {
        remember(null);
        if (result?.error) toast(failureText(result.error.code, 'install'));
        return;
      }
      forget('target');
      toast(`${name} updated to ${mark.target}`);
    }
    if (mark.app) await resumeApp({ app: true, tries: mark.tries });
    else if (mark.filesAfterApp) await resumeFiles();
  }

  // ---- The banner ----

  function hideBanner() {
    banner?.remove();
    banner = null;
    bannerShown = '';
  }
  async function announce() {
    if (!drawn || silenced) return;
    let info;
    try { info = await updates.status(); } catch { return; }
    const files = info?.availableVersion, app = info?.hostAvailableVersion;
    const signature = files || app ? `${files || ''}|${app || ''}` : '';
    if (silenced || !signature || signature === read(DISMISSED)) { hideBanner(); return; }
    if (signature === bannerShown) return;
    hideBanner();
    bannerShown = signature;
    let subject = name;
    // Only the app package is new: inside App² that is App², which hostReview() does not name.
    if (!files) subject = await updates.hostReview().then(value => value?.name ? name : 'App²', () => 'App²');
    if (silenced || bannerShown !== signature || banner) return;
    banner = el('div', 'update-banner', el('p', '', `Update available for ${subject.replace(/-/g, '\u2011')}`), el('div', 'update-banner-actions',
      button('update-quiet', 'Later', () => { write(DISMISSED, signature); hideBanner(); }),
      button('update-primary', 'Review', open)));
    banner.setAttribute('role', 'status');
    document.body.append(banner);
  }

  let opening = false;
  async function open() {
    if (!updates.available || opening) return;
    opening = true;
    try {
      if (!drawn) { await updates.open(); return; }
      show();
      await check();
    } finally {
      opening = false;
    }
  }

  // Pull down at the top of the home pane to check for updates (disabled when updates are unavailable, e.g. store builds).
  function attachPull({ target, enabled = () => true, ignore = () => false } = {}) {
    if (!target || !updates.available) return () => {};
    const threshold = 72;
    const indicator = el('div', 'pull-update-indicator');
    indicator.setAttribute('aria-hidden', 'true');
    indicator.hidden = true;
    document.body.append(indicator);
    let startPoint = null;
    let distance = 0;

    const canPull = () => Boolean(updates.available) && enabled() && !opening && !busy && !sheet?.open
      && target.classList.contains('active') && (globalThis.scrollY || 0) <= 0
      && !document.querySelector?.('dialog[open]');
    const keepsDrag = node => {
      const field = node?.closest?.('input, textarea, select, [contenteditable]');
      if (field && (field.tagName !== 'TEXTAREA' || document.body?.classList?.contains('kb')
        || field.scrollHeight > field.clientHeight)) return true;
      return Boolean(ignore(node));
    };
    const reset = () => {
      startPoint = null;
      distance = 0;
      indicator.hidden = true;
    };
    const onTouchStart = event => {
      reset();
      if (event.touches.length !== 1 || !canPull() || keepsDrag(event.target)) return;
      const { clientX, clientY } = event.touches[0];
      startPoint = { clientX, clientY };
    };
    const onTouchMove = event => {
      if (!startPoint) return;
      if (event.touches.length !== 1 || !canPull() || !event.cancelable) { reset(); return; }
      const { clientX, clientY } = event.touches[0];
      const delta = clientY - startPoint.clientY;
      if (delta <= 0 || Math.abs(clientX - startPoint.clientX) > delta) { reset(); return; }
      event.preventDefault();
      distance = delta;
      const progress = Math.min(delta / threshold, 1);
      indicator.hidden = false;
      indicator.style.transform = `translateY(${progress * 36}px) rotate(${progress * 360}deg)`;
    };
    const onTouchEnd = () => {
      const ready = distance >= threshold && canPull();
      reset();
      if (ready) open().catch(() => toast('Could not open updates. Try again.'));
    };

    target.addEventListener('touchstart', onTouchStart, { passive: true });
    target.addEventListener('touchmove', onTouchMove, { passive: false });
    target.addEventListener('touchcancel', reset);
    target.addEventListener('touchend', onTouchEnd);
    return () => {
      reset();
      target.removeEventListener('touchstart', onTouchStart);
      target.removeEventListener('touchmove', onTouchMove);
      target.removeEventListener('touchcancel', reset);
      target.removeEventListener('touchend', onTouchEnd);
      indicator.remove();
    };
  }

  return {
    open,
    attachPull,
    // Once per page load. Takes over from App²'s own banner where the host lets the page draw updates.
    async start() {
      if (!updates.available) return;
      const info = await updates.status().catch(() => null);
      if (info?.review !== true) return;
      drawn = true;
      await updates.drawUpdates().catch(() => {});
      window.addEventListener('app2:updates', announce);
      await resume(info);
      await announce();
      // The host's check on launch finishes later and sends no event.
      setTimeout(announce, 10000);
    }
  };
}
