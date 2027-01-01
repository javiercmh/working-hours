// ui.js — DOM rendering, event handling, and user interaction for Working Hours.
// Goes through store.js; never calls bridge directly. See AGENTS.md for platform rules.

import * as store from './store.js';
import { createBackupDialog } from './backup.js';
import { createUpdates } from './updates.js';
import * as bridge from './bridge.js';
import { attachTimeField } from './timefield.js';

const $ = (id) => document.getElementById(id);

const ACCENTS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#a855f7', '#ec4899'];
const SAVE_DEBOUNCE = 250;
// Fixed id so every reschedule replaces the previous alarm instead of stacking.
const REMINDER_ID = 1015;
const BREAK_TIMER_ID = 1016;

// Set once the host reports a refused prompt: Android won't show it again, so the
// only remaining route is the system notification screen.
let notifPromptRefused = false;

let toastTimer = null;
let onToastExpire = null;

// Attached stepper controls, keyed by field name.
const fields = {};

// --- Date & Time Formatting Helpers ---

export function getTodayIso() {
  return store.localIso();
}

export function getYesterdayIso() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return store.localIso(d);
}

/**
 * Formats "YYYY-MM-DD" in the chosen date format (Settings → Date format). Built by hand
 * rather than with toLocaleDateString, whose output depends on the device's language.
 * German keeps German weekdays (Di); the other formats use English ones (Tue).
 */
export function formatDate(dateStr, includeWeekday = true, format = store.settings.dateFormat) {
  if (!dateStr) return '';
  try {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      const fmt = store.normalizeDateFormat(format);
      const formatted = {
        de: `${day}.${month}.${year}`,
        'en-GB': `${day}/${month}/${year}`,
        'en-US': `${month}/${day}/${year}`,
        iso: `${year}-${month}-${day}`
      }[fmt];
      if (includeWeekday) {
        const weekday = d.toLocaleDateString(fmt === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short' }).replace(/\.$/, '');
        return `${weekday}, ${formatted}`;
      }
      return formatted;
    }
  } catch (_) {}
  return dateStr;
}

export function formatCurrentTime() {
  const now = new Date();
  const h = String(now.getHours()).padStart(2, '0');
  const m = String(now.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

// --- Toast with Non-Blocking Undo ---

export function toast(message, undoLabel = null, onUndo = null, onExpire = null) {
  runPendingExpiry();

  const toastEl = $('toast');
  const textEl = $('toast-text');
  const actionEl = $('toast-action');
  if (!toastEl || !textEl) return;

  textEl.textContent = message;
  actionEl.hidden = !undoLabel;
  if (undoLabel) actionEl.textContent = undoLabel;
  toastEl.hidden = false;

  onToastExpire = onExpire;
  actionEl.onclick = () => {
    onToastExpire = null;
    clearTimeout(toastTimer);
    toastEl.hidden = true;
    if (onUndo) onUndo();
  };

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
    runPendingExpiry();
  }, undoLabel ? 5000 : 2500);
}

function runPendingExpiry() {
  const pending = onToastExpire;
  onToastExpire = null;
  if (pending) pending();
}

// --- Autosave engine ---
// bridge.writeFile is synchronous, so a flush is durable the moment it returns.
// The debounce only coalesces rapid stepper taps; every exit path flushes it.

let saveTimer = null;
let pendingSave = null;

function scheduleSave(fn) {
  pendingSave = fn;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE);
}

export function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const fn = pendingSave;
  pendingSave = null;
  if (fn) fn();
}

// Today's save state lives in the header chip — a checkmark, no timestamp.
const TODAY_STATUS = {
  none: { text: 'Not logged', className: 'badge', label: 'Not logged' },
  pending: { text: '\u2022', className: 'badge', label: 'Saving' },
  saved: { text: '\u2713', className: 'badge positive', label: 'Saved' }
};

function setTodayStatus(state) {
  const chip = $('today-status-chip');
  if (!chip) return;
  const { text, className, label } = TODAY_STATUS[state] || TODAY_STATUS.none;
  chip.textContent = text;
  chip.className = className;
  chip.setAttribute('aria-label', label);
}

// --- Confirm dialog ---

let confirmPending = null;

/**
 * In-app replacement for window.confirm(): Android's WebView titles that dialog with the
 * page's internal address. Resolves true on the confirm button, false on Cancel, Esc,
 * Android back or a backdrop tap. `keep` adds a ticked "keep the hours" checkbox and the
 * balance that results from it; read `#confirm-keep` once the answer is true.
 */
export function askConfirm(message, { confirmLabel = 'Discard', danger = true, keep = null } = {}) {
  const dialog = $('confirm-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(message));
  if (confirmPending) return confirmPending;

  $('confirm-message').textContent = message;
  $('confirm-balance').hidden = !keep;
  if (keep) {
    const box = $('confirm-keep');
    const showBalance = () => { $('confirm-balance-value').textContent = keep.balance(box.checked); };
    $('confirm-keep-label').textContent = keep.label;
    box.checked = true;
    box.onchange = showBalance;
    showBalance();
  }
  const ok = $('btn-confirm-ok');
  ok.textContent = confirmLabel;
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;

  confirmPending = new Promise((resolve) => {
    const finish = (result) => {
      ok.onclick = null;
      $('btn-confirm-cancel').onclick = null;
      dialog.oncancel = null;
      dialog.onclick = null;
      if (dialog.open) dialog.close();
      confirmPending = null;
      resolve(result);
    };
    ok.onclick = () => finish(true);
    $('btn-confirm-cancel').onclick = () => finish(false);
    dialog.oncancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    dialog.onclick = (e) => {
      if (e.target === dialog) finish(false);
    };
  });
  dialog.showModal();
  $('btn-confirm-cancel').focus();
  return confirmPending;
}

// --- Today's Shift Editor ---

const DAY_TYPE_LABELS = {
  work: 'Work',
  holiday: 'Holiday',
  sick: 'Sick day',
  timeoff: 'Time off'
};

const HALF_DAY_LABELS = {
  holiday: '½ Holiday',
  timeoff: '½ Time off'
};

const SPLIT_LABELS = {
  work: 'Work',
  short: 'Short',
  holiday: 'Holiday',
  timeoff: 'Overtime',
  extra: 'Extra'
};

function renderTypeControl({ typeId, portionId, workFieldsId, leaveBoxId, leaveLabelId, type, halfDay }) {
  const typeContainer = $(typeId);
  if (typeContainer) {
    typeContainer.querySelectorAll('.segment').forEach((seg) => {
      const active = seg.dataset.type === type;
      seg.classList.toggle('active', active);
      seg.setAttribute('aria-checked', String(active));
    });
  }

  const leave = store.isLeaveType(type);
  const fullLeave = leave && !(store.supportsHalfDay(type) && halfDay);

  const portionContainer = $(portionId);
  if (portionContainer) {
    portionContainer.hidden = !store.supportsHalfDay(type);
    portionContainer.querySelectorAll('.segment').forEach((seg) => {
      const active = seg.dataset.portion === (halfDay ? 'half' : 'full');
      seg.classList.toggle('active', active);
      seg.setAttribute('aria-checked', String(active));
    });
  }

  const workFields = $(workFieldsId);
  if (workFields) workFields.hidden = fullLeave;

  const leaveBox = $(leaveBoxId);
  if (leaveBox) {
    leaveBox.hidden = !fullLeave;
    leaveBox.classList.toggle('type-holiday', type === 'holiday');
    leaveBox.classList.toggle('type-sick', type === 'sick');
    leaveBox.classList.toggle('type-timeoff', type === 'timeoff');
  }

  const leaveLabel = $(leaveLabelId);
  if (leaveLabel && fullLeave) {
    leaveLabel.textContent = DAY_TYPE_LABELS[type] || 'Day off';
  }
}

let todayDirty = false;
let todayType = 'work';
let todayHalfDay = false;

export function initTodayEditor() {
  const todayDate = getTodayIso();
  const dateChip = $('today-date-chip');
  if (dateChip) dateChip.textContent = formatDate(todayDate, true);

  const existing = store.findEntryByDate(todayDate);
  todayType = store.normalizeEntryType(existing?.type);
  todayHalfDay = store.isHalfLeave(existing);

  fields.todayStart?.set(existing?.startTime || store.settings.defaultStartTime || '08:30');
  fields.todayEnd?.set(existing?.endTime || store.settings.defaultEndTime || '17:00');
  fields.todayBreak?.set(existing?.breakTime || store.settings.defaultBreakTime || '00:30');

  renderTypeControl({
    typeId: 'today-type-segmented',
    portionId: 'today-portion-segmented',
    workFieldsId: 'today-work-fields',
    leaveBoxId: 'today-leave-box',
    leaveLabelId: 'today-leave-label',
    type: todayType,
    halfDay: todayHalfDay
  });

  todayDirty = !!existing;
  setTodayStatus(existing ? 'saved' : 'none');

  updateTodayPreview();
  tickBreakTimer();
}

// --- Break timer (Today card) ---

function renderBreakTimer(entry) {
  const running = !!entry;
  const button = $('btn-today-break-timer');
  const label = running ? '■' : '▶';
  // Only touch the DOM on a change: this runs every second.
  if (button && button.textContent !== label) {
    button.textContent = label;
    button.classList.toggle('running', running);
    button.setAttribute('aria-label', running ? 'Stop break timer' : 'Start break timer');
  }
  fields.todayBreak?.setSeconds(running ? Math.floor(Math.max(0, Date.now() - entry.breakTimerStart) / 1000) % 60 : null);
}

function showBreak(entry) {
  fields.todayBreak?.set(entry.breakTime);
  updateTodayPreview();
  if ($('pane-dashboard')?.classList.contains('active')) renderDashboard();
}

// The notification counts from the moment a break with no earlier minutes would have started.
// Only re-posted when that changes (±15 min), so a swiped-away one stays away.
let notifiedSince;

function syncBreakNotification(entry) {
  const since = entry ? entry.breakTimerStart - store.timeToMinutes(entry.breakTime) * 60000 : null;
  if (since === notifiedSince) return;
  notifiedSince = since;
  if (since === null) {
    bridge.cancelNotification(BREAK_TIMER_ID);
  } else {
    bridge.timerNotification.show(BREAK_TIMER_ID, since, endOfDay(entry.date), 'Break', 'Stop');
  }
}

function endOfDay(date) {
  const midnight = new Date(`${date}T00:00:00`);
  midnight.setDate(midnight.getDate() + 1);
  return midnight.getTime();
}

export function tickBreakTimer() {
  let entry = store.findRunningBreak();
  if (!entry) {
    renderBreakTimer(null);
    syncBreakNotification(null);
    return;
  }

  // A timer left running past its day ends at midnight.
  if (entry.date !== getTodayIso()) {
    const midnight = endOfDay(entry.date);
    store.stopBreakTimer(entry, Math.min(midnight, bridge.timerNotification.takeStop(BREAK_TIMER_ID) || midnight));
    initTodayEditor();
    renderDashboard();
    toast('Break timer stopped at midnight');
    return;
  }

  // Don't move the value under someone typing it, or under today's open sheet:
  // the anchor catches up afterwards.
  if (sheetDate === entry.date || document.activeElement === fields.todayBreak?.input) return;

  flushSave(); // A pending ±15 min edit lands before elapsed minutes are added.
  entry = store.findRunningBreak();

  const stoppedAt = entry && bridge.timerNotification.takeStop(BREAK_TIMER_ID);
  if (stoppedAt) {
    store.stopBreakTimer(entry, stoppedAt);
    showBreak(entry);
    entry = null;
  } else if (entry && store.foldBreakTimer(entry)) {
    showBreak(entry);
  }
  renderBreakTimer(entry);
  syncBreakNotification(entry);
}

function toggleBreakTimer() {
  flushSave();
  const running = store.findRunningBreak();
  if (running) {
    // Stop may have been tapped on the notification first.
    store.stopBreakTimer(running, bridge.timerNotification.takeStop(BREAK_TIMER_ID) || Date.now());
    showBreak(running);
    setTodayStatus('saved');
  } else {
    todayDirty = true;
    saveTodayNow(); // The timer lives on today's entry, so it has to exist.
    store.startBreakTimer(getTodayIso());
    if (!bridge.hasNotificationPermission()) bridge.requestNotificationPermission();
  }
  tickBreakTimer();
}

export function updateTodayPreview() {
  renderPreview({
    date: getTodayIso(),
    type: todayType,
    halfDay: todayHalfDay,
    start: fields.todayStart?.get() || '00:00',
    end: fields.todayEnd?.get() || '00:00',
    brk: fields.todayBreak?.get() || '00:00',
    netEl: $('today-net-time'),
    overtimeEl: $('today-overtime'),
    overnightEl: $('today-overnight'),
    hintEl: $('today-nonworking-hint'),
    prefix: 'today',
    leaveBadgeEl: $('today-leave-badge'),
    leaveTextEl: $('today-leave-text')
  });
}

// Draws the day-split bar into `${id}` / `${id}-label` / `${id}-value` / `${id}-bar`.
function renderSplit(id, split) {
  const box = $(id);
  if (!box) return;
  box.hidden = !split;
  if (!split) return;

  const label = $(`${id}-label`);
  if (label) label.textContent = `Your ${store.minutesToTime(split.target)} day`;
  const value = $(`${id}-value`);
  if (value) {
    value.textContent = store.minutesToTime(split.dayMins, true);
    value.className = `overtime-value ${split.dayMins > 0 ? 'positive' : split.dayMins < 0 ? 'negative' : 'neutral'}`;
  }
  const bar = $(`${id}-bar`);
  if (!bar) return;
  bar.textContent = '';
  split.parts.forEach(({ kind, mins }) => {
    const seg = document.createElement('div');
    seg.className = `split-seg split-${kind}`;
    seg.style.flexGrow = String(mins);
    const text = `${SPLIT_LABELS[kind]} ${store.minutesToTime(mins)}`;
    seg.title = text;
    const span = document.createElement('span');
    span.textContent = text;
    seg.appendChild(span);
    bar.appendChild(seg);
  });
}

function renderLimits(box, entry) {
  if (!box) return;
  showWarnings(box, store.limitIssues(entry).map((issue) => issue.text));
}

function showWarnings(box, issues) {
  box.hidden = !issues.length;
  box.replaceChildren(...issues.map((text) => {
    const line = document.createElement('p');
    line.textContent = text;
    return line;
  }));
}

function renderPreview({ date, type = 'work', halfDay = false, start, end, brk, netEl, overtimeEl, overnightEl, hintEl, prefix, leaveBadgeEl, leaveTextEl }) {
  const netMins = store.calcNetMinutes(start, end, brk);
  const workingDay = store.isWorkingDay(date);
  const targetMins = store.dayTargetMinutes(date, store.settings.dailyTargetTime, { type, halfDay });
  const diffMins = netMins - targetMins;

  if (netEl) netEl.textContent = store.minutesToTime(netMins);
  if (overtimeEl) {
    overtimeEl.textContent = store.minutesToTime(diffMins, true);
    overtimeEl.className = `overtime-value ${diffMins >= 0 ? 'positive' : 'negative'}`;
  }
  if (overnightEl) overnightEl.hidden = !store.isOvernight(start, end);
  if (hintEl) hintEl.hidden = workingDay;

  renderLimits($(`${prefix}-limits`), { date, type, halfDay, startTime: start, endTime: end, breakTime: brk });

  // Holiday and time off show the day as a bar instead of the net/overtime rows.
  const entry = { date, type, halfDay, startTime: start, endTime: end, breakTime: brk };
  const split = store.daySplit(entry, store.settings.dailyTargetTime);
  const halfSplit = split && store.isHalfLeave(entry) ? split : null;
  const fullSplit = split && store.isFullLeave(entry) ? split : null;
  const netRows = $(`${prefix}-net-rows`);
  if (netRows) netRows.hidden = !!halfSplit;
  renderSplit(`${prefix}-split`, halfSplit);
  renderSplit(`${prefix}-leave-split`, fullSplit);
  const leaveHead = $(`${prefix}-leave-head`);
  if (leaveHead) leaveHead.hidden = !!fullSplit;

  // On a half day the times are the part you work, not the part you take off.
  const halfLeave = store.isHalfLeave(entry);
  const startLabel = $(`${prefix}-start-label`);
  if (startLabel) startLabel.textContent = halfLeave ? 'Working from' : 'Start';
  const endLabel = $(`${prefix}-end-label`);
  if (endLabel) endLabel.textContent = halfLeave ? 'Working until' : 'End';

  // Full-day box: holiday/sick are neutral, time off costs the day's target.
  const dayMins = store.calcDayOvertimeMinutes({ date, type, halfDay }, store.settings.dailyTargetTime);
  const dayStr = store.minutesToTime(dayMins, true);
  if (leaveBadgeEl) {
    leaveBadgeEl.textContent = dayStr;
    leaveBadgeEl.className = dayMins < 0 ? 'badge negative' : 'badge';
  }
  if (leaveTextEl) {
    leaveTextEl.textContent = store.isTimeOffType(type)
      ? (fullSplit ? 'Full day off, taken from your overtime.' : `Full day off, taken from your overtime balance. Counts as ${dayStr}.`)
      : 'Full day off — counts as 00:00 overtime.';
  }
}

function saveTodayNow() {
  const date = getTodayIso();
  store.addOrUpdateEntry({
    date,
    type: todayType,
    halfDay: todayHalfDay,
    startTime: fields.todayStart?.get(),
    endTime: fields.todayEnd?.get(),
    breakTime: fields.todayBreak?.get()
  });

  setTodayStatus('saved');
  syncReminder();
}

// Only a real interaction may create today's entry — otherwise merely opening
// the app would silently log a full default day.
function onTodayEdit() {
  todayDirty = true;
  updateTodayPreview();
  setTodayStatus('pending');
  scheduleSave(saveTodayNow);
}

// --- Shift Editor Sheet (any day) ---

let sheetDate = null;
let sheetDirty = false;
let sheetType = 'work';
let sheetHalfDay = false;

function sheetEntry() {
  return sheetDate ? store.findEntryByDate(sheetDate) : null;
}

export function openSheet(dateStr) {
  const sheet = $('sheet-editor');
  if (!sheet) return;

  sheetDate = dateStr || getYesterdayIso();

  // Future dates are allowed: they become planned days.
  const dateInput = $('input-sheet-date');
  if (dateInput) dateInput.value = sheetDate;
  loadSheetDate(sheetDate);

  if (typeof sheet.showModal === 'function' && !sheet.open) sheet.showModal();
  else sheet.setAttribute('open', '');
}

function loadSheetDate(dateStr) {
  sheetDate = null;
  tickBreakTimer(); // Show today's break up to now.
  sheetDate = dateStr;
  const existing = sheetEntry();
  sheetType = store.normalizeEntryType(existing?.type);
  sheetHalfDay = store.isHalfLeave(existing);

  const dateText = $('sheet-date-text');
  if (dateText) dateText.textContent = formatDate(sheetDate, true);

  renderSheetPlannedState(existing);

  fields.sheetStart?.set(existing?.startTime || store.settings.defaultStartTime || '08:30');
  fields.sheetEnd?.set(existing?.endTime || store.settings.defaultEndTime || '17:00');
  fields.sheetBreak?.set(existing?.breakTime || store.settings.defaultBreakTime || '00:30');

  renderTypeControl({
    typeId: 'sheet-type-segmented',
    portionId: 'sheet-portion-segmented',
    workFieldsId: 'sheet-work-fields',
    leaveBoxId: 'sheet-leave-box',
    leaveLabelId: 'sheet-leave-label',
    type: sheetType,
    halfDay: sheetHalfDay
  });

  const deleteBtn = $('btn-sheet-delete');
  if (deleteBtn) deleteBtn.hidden = !existing;

  setSheetDirty(false);
  updateSheetPreview();
}

export function updateSheetPreview() {
  const start = fields.sheetStart?.get() || '00:00';
  const end = fields.sheetEnd?.get() || '00:00';
  const brk = fields.sheetBreak?.get() || '00:00';
  renderPreview({
    date: sheetDate,
    type: sheetType,
    halfDay: sheetHalfDay,
    start,
    end,
    brk,
    netEl: $('sheet-net-time'),
    overtimeEl: $('sheet-overtime'),
    overnightEl: $('sheet-overnight'),
    hintEl: $('sheet-nonworking-hint'),
    prefix: 'sheet',
    leaveBadgeEl: $('sheet-leave-badge'),
    leaveTextEl: $('sheet-leave-text')
  });

  // A planned day shows what the balance will be once every plan has happened.
  const planned = !!sheetDate && sheetDate > getTodayIso();
  const projection = $('sheet-projection');
  if (projection) projection.hidden = !planned;
  if (planned) {
    const draft = { date: sheetDate, type: sheetType, halfDay: sheetHalfDay, startTime: start, endTime: end, breakTime: brk };
    const mins = store.projectedWithDraft(draft);
    const valueEl = $('sheet-projection-value');
    if (valueEl) {
      valueEl.textContent = store.minutesToTime(mins, true);
      valueEl.className = `overtime-value ${mins >= 0 ? 'positive' : 'negative'}`;
    }
  }
}

function daysFromToday(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map((n) => parseInt(n, 10));
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(y, m - 1, d) - today) / 86400000);
}

function renderSheetPlannedState(existing) {
  const planned = !!sheetDate && sheetDate > getTodayIso();
  const chip = $('sheet-planned-chip');
  if (chip) {
    chip.hidden = !planned;
    if (planned) {
      const days = daysFromToday(sheetDate);
      chip.textContent = days === 1 ? 'Tomorrow · planned' : `In ${days} days · planned`;
    }
  }
  const title = $('sheet-title');
  if (title) title.textContent = existing ? (planned ? 'Edit plan' : 'Edit day') : (planned ? 'Plan a day' : 'New day');
  const saveBtn = $('btn-sheet-save');
  if (saveBtn) saveBtn.textContent = planned ? 'Save plan' : 'Save';
}

// The sheet has no status text: the Save button is the only state indicator.
function setSheetDirty(dirty) {
  sheetDirty = dirty;
  const saveBtn = $('btn-sheet-save');
  if (!saveBtn) return;
  saveBtn.classList.toggle('btn-primary', dirty);
  saveBtn.classList.toggle('btn-ghost', !dirty);
}

function saveSheetNow() {
  if (!sheetDate) return;
  store.addOrUpdateEntry({
    date: sheetDate,
    type: sheetType,
    halfDay: sheetHalfDay,
    startTime: fields.sheetStart?.get(),
    endTime: fields.sheetEnd?.get(),
    breakTime: fields.sheetBreak?.get()
  });

  const deleteBtn = $('btn-sheet-delete');
  if (deleteBtn) deleteBtn.hidden = false;
  renderSheetPlannedState(sheetEntry());

  setSheetDirty(false);
  syncReminder();
  renderDashboard();
  if (sheetDate === getTodayIso()) refreshTodayFromStore();
}

// Any other day is saved by hand — editing only marks the sheet dirty.
function onSheetEdit() {
  updateSheetPreview();
  setSheetDirty(true);
}

async function closeSheet({ force = false } = {}) {
  if (sheetDirty && !force && !(await askConfirm('Discard unsaved changes?'))) return false;

  const sheet = $('sheet-editor');
  if (sheet) {
    if (typeof sheet.close === 'function' && sheet.open) sheet.close();
    else sheet.removeAttribute('open');
  }
  sheetDate = null;
  setSheetDirty(false);
  renderDashboard();
  refreshTodayFromStore();
  return true;
}

// Re-sync the Today card without wiping an in-progress edit elsewhere.
function refreshTodayFromStore() {
  if (document.getElementById('pane-today')?.classList.contains('active')) {
    initTodayEditor();
  }
}

// --- Setup Event Listeners for Tracker View ---

export function setupTrackerEvents() {
  // Today's day type & full/half selector
  const syncTodayTypeUI = () => renderTypeControl({
    typeId: 'today-type-segmented',
    portionId: 'today-portion-segmented',
    workFieldsId: 'today-work-fields',
    leaveBoxId: 'today-leave-box',
    leaveLabelId: 'today-leave-label',
    type: todayType,
    halfDay: todayHalfDay
  });

  document.querySelectorAll('#today-type-segmented .segment').forEach((seg) => {
    seg.addEventListener('click', () => {
      const next = store.normalizeEntryType(seg.dataset.type);
      if (next === todayType) return;
      todayType = next;
      if (!store.supportsHalfDay(todayType)) todayHalfDay = false;
      syncTodayTypeUI();
      onTodayEdit();
    });
  });

  document.querySelectorAll('#today-portion-segmented .segment').forEach((seg) => {
    seg.addEventListener('click', () => {
      const nextHalf = seg.dataset.portion === 'half';
      if (nextHalf === todayHalfDay) return;
      todayHalfDay = nextHalf;
      syncTodayTypeUI();
      onTodayEdit();
    });
  });

  // Today's steppers
  fields.todayStart = attachTimeField($('stepper-today-start'), { mode: 'clock', onCommit: onTodayEdit });
  fields.todayEnd = attachTimeField($('stepper-today-end'), { mode: 'clock', onCommit: onTodayEdit });
  fields.todayBreak = attachTimeField($('stepper-today-break'), {
    mode: 'duration',
    onCommit: onTodayEdit,
    // While the timer runs, ±15 min adds exactly 15 instead of snapping to the grid.
    snap: () => !store.findRunningBreak()
  });
  $('btn-today-break-timer')?.addEventListener('click', toggleBreakTimer);
  setInterval(tickBreakTimer, 1000);
  addEventListener('focus', tickBreakTimer);
  addEventListener('app2:notifperm', () => {
    notifiedSince = undefined; // Permission may have just been granted: post it now.
    tickBreakTimer();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tickBreakTimer();
  });

  $('btn-today-now-start')?.addEventListener('click', () => {
    fields.todayStart?.set(formatCurrentTime());
    onTodayEdit();
  });
  $('btn-today-now-end')?.addEventListener('click', () => {
    fields.todayEnd?.set(formatCurrentTime());
    onTodayEdit();
  });

  // --- Sheet editor ---
  const syncSheetTypeUI = () => renderTypeControl({
    typeId: 'sheet-type-segmented',
    portionId: 'sheet-portion-segmented',
    workFieldsId: 'sheet-work-fields',
    leaveBoxId: 'sheet-leave-box',
    leaveLabelId: 'sheet-leave-label',
    type: sheetType,
    halfDay: sheetHalfDay
  });

  document.querySelectorAll('#sheet-type-segmented .segment').forEach((seg) => {
    seg.addEventListener('click', () => {
      const next = store.normalizeEntryType(seg.dataset.type);
      if (next === sheetType) return;
      sheetType = next;
      if (!store.supportsHalfDay(sheetType)) sheetHalfDay = false;
      syncSheetTypeUI();
      onSheetEdit();
    });
  });

  document.querySelectorAll('#sheet-portion-segmented .segment').forEach((seg) => {
    seg.addEventListener('click', () => {
      const nextHalf = seg.dataset.portion === 'half';
      if (nextHalf === sheetHalfDay) return;
      sheetHalfDay = nextHalf;
      syncSheetTypeUI();
      onSheetEdit();
    });
  });

  fields.sheetStart = attachTimeField($('stepper-sheet-start'), { mode: 'clock', onCommit: onSheetEdit });
  fields.sheetEnd = attachTimeField($('stepper-sheet-end'), { mode: 'clock', onCommit: onSheetEdit });
  fields.sheetBreak = attachTimeField($('stepper-sheet-break'), { mode: 'duration', onCommit: onSheetEdit });

  $('btn-sheet-now-start')?.addEventListener('click', () => {
    fields.sheetStart?.set(formatCurrentTime());
    onSheetEdit();
  });
  $('btn-sheet-now-end')?.addEventListener('click', () => {
    fields.sheetEnd?.set(formatCurrentTime());
    onSheetEdit();
  });

  const sheetDateInput = $('input-sheet-date');
  // Tapping anywhere on the field opens the picker (desktop browsers only open it from the icon).
  sheetDateInput?.addEventListener('click', () => {
    try { sheetDateInput.showPicker?.(); } catch (_) {}
  });
  sheetDateInput?.addEventListener('change', async () => {
    if (sheetDirty && !(await askConfirm('Discard unsaved changes?'))) {
      sheetDateInput.value = sheetDate;
      return;
    }
    loadSheetDate(sheetDateInput.value || getYesterdayIso());
  });

  $('btn-sheet-save')?.addEventListener('click', () => {
    saveSheetNow();
    closeSheet({ force: true });
  });

  $('btn-open-prev-day')?.addEventListener('click', () => openSheet(getYesterdayIso()));
  $('btn-sheet-close')?.addEventListener('click', () => closeSheet());

  // Backdrop tap and the Android back button both close via `cancel`/`close`.
  const sheet = $('sheet-editor');
  sheet?.addEventListener('cancel', (e) => {
    e.preventDefault();
    closeSheet();
  });
  sheet?.addEventListener('click', (e) => {
    if (e.target === sheet) closeSheet();
  });


  $('btn-sheet-delete')?.addEventListener('click', async () => {
    const entry = sheetEntry();
    if (!entry) return;
    const carried = await confirmDayDelete(entry);
    if (carried === null) return;
    const removed = store.removeEntry(entry.id);
    if (removed) store.adjustStartingBalance(carried);
    syncReminder();
    closeSheet({ force: true });
    if (removed) {
      toast('Entry deleted', 'Undo', () => {
        flushSave(); // A pending Today save must not run after the restore.
        store.restoreEntry(removed.entry, removed.index);
        store.adjustStartingBalance(-carried);
        syncReminder();
        renderDashboard();
        refreshTodayFromStore();
      });
    }
  });
}

/**
 * Confirms deleting one day. Resolves the minutes to move into the starting balance (0 lets
 * the total change), or null when cancelled. A day that adds nothing is not asked about, and
 * neither is today: it is usually deleted to be logged again, so its hours never stay.
 */
async function confirmDayDelete(entry) {
  const minutes = store.countedOvertimeMinutes([entry]);
  if (!minutes || entry.date === getTodayIso()) return 0;

  const { totalMins } = store.calcTotalOvertime();
  const confirmed = await askConfirm(`Delete ${formatDate(entry.date, true)}?`, {
    confirmLabel: 'Delete',
    keep: {
      label: 'Keep its hours in my balance',
      balance: (checked) => store.minutesToTime(checked ? totalMins : totalMins - minutes, true)
    }
  });
  if (!confirmed) return null;
  return $('confirm-keep').checked ? minutes : 0;
}

// --- Delete Entries ---

const dayCount = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * Asks which entries to delete: everything up to a date, or all but today's. Resolves
 * `{ list, carried }`, or null when cancelled, Esc, Android back or a backdrop tap.
 */
function askDeleteEntries() {
  const dialog = $('delete-dialog');
  const input = $('input-delete-date');
  const keep = $('delete-keep');
  const ok = $('btn-delete-ok');
  const segments = [...document.querySelectorAll('#delete-scope .segment')];
  let all = false;

  // Today's entry is never deleted here, so "up to" ends yesterday; it starts at last month's end.
  const now = new Date();
  const lastMonthEnd = store.localIso(new Date(now.getFullYear(), now.getMonth(), 0));
  input.max = getYesterdayIso();
  input.value = lastMonthEnd;
  keep.checked = true;

  // The field is never rewritten: that would break a date while it is being typed. A date
  // that is missing or later than yesterday selects nothing.
  const validDate = () => !!input.value && input.value <= input.max;
  const selection = () => {
    if (all) return store.entries.filter((e) => e.date !== getTodayIso());
    return validDate() ? store.entries.filter((e) => e.date <= input.value) : [];
  };

  const render = () => {
    const list = selection();
    const minutes = store.countedOvertimeMinutes(list);
    const open = list.filter((e) => !e.transferred && !store.isPlanned(e)).length;
    const planned = list.filter((e) => store.isPlanned(e)).length;
    const todayStays = all && !!store.findEntryByDate(getTodayIso());
    const { totalMins } = store.calcTotalOvertime();

    segments.forEach((seg) => {
      const active = (seg.dataset.scope === 'all') === all;
      seg.classList.toggle('active', active);
      seg.setAttribute('aria-checked', String(active));
    });
    $('delete-until').hidden = all;
    $('delete-date-text').textContent = input.value ? formatDate(input.value, true) : 'Pick a date';
    let summary;
    if (list.length) {
      summary = `${dayCount(list.length)}${planned ? ` (${planned} planned)` : ''} will be deleted. This cannot be undone.`;
    } else if (all) {
      summary = 'Nothing to delete.';
    } else {
      summary = validDate() ? 'No days up to this date.' : 'Pick a date before today.';
    }
    $('delete-count').textContent = todayStays ? `${summary} Today stays.` : summary;
    $('delete-warning').textContent = `\u26a0 ${open} of them not yet in Excel`;
    $('delete-warning').hidden = !open;
    $('delete-balance').hidden = !minutes;
    $('delete-balance-value').textContent = store.minutesToTime(keep.checked ? totalMins : totalMins - minutes, true);
    ok.textContent = list.length ? `Delete ${dayCount(list.length)}` : 'Delete';
    ok.disabled = !list.length;
  };

  segments.forEach((seg) => {
    seg.onclick = () => {
      all = seg.dataset.scope === 'all';
      render();
    };
  });
  input.onclick = () => {
    try { input.showPicker?.(); } catch (_) {}
  };
  input.onchange = render;
  keep.onchange = render;
  render();

  return new Promise((resolve) => {
    const finish = (confirmed) => {
      const list = selection();
      const carried = keep.checked ? store.countedOvertimeMinutes(list) : 0;
      dialog.close();
      resolve(confirmed ? { list, carried } : null);
    };
    ok.onclick = () => finish(true);
    $('btn-delete-cancel').onclick = () => finish(false);
    dialog.oncancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    dialog.onclick = (e) => {
      if (e.target === dialog) finish(false);
    };
    dialog.showModal();
    $('btn-delete-cancel').focus();
  });
}

// --- Reminders ---

/**
 * Re-arms the reminder from today's logged entry. Cheap and idempotent, so it runs
 * after every change that could move the end time, and at boot.
 */
export function syncReminder() {
  bridge.cancelScheduledNotification(REMINDER_ID);

  const allowed = bridge.hasNotificationPermission() && bridge.schedulesExactly();
  renderPermissionRow();
  $('reminder-list').hidden = !allowed;
  const on = !!store.settings.reminderEnabled;
  $('end-reminder').querySelector('.reminder-lead').hidden = !on;

  let status = 'Off';
  if (allowed && on) {
    const entry = store.findEntryByDate(getTodayIso());
    const lead = parseInt(store.settings.reminderLeadMinutes, 10) || 0;
    const at = store.reminderTimestamp(entry, lead);
    const body = lead > 0
      ? `${lead} min left — your day ends at ${entry?.endTime}.`
      : `Your day ends now (${entry?.endTime}).`;

    if (!entry) status = 'Set once today is logged';
    else if (store.isFullLeave(entry)) status = 'No reminder on a day off';
    else if (!at || at <= Date.now()) status = 'Today\'s time has passed';
    else if (!bridge.scheduleNotification(REMINDER_ID, at, 'Working Hours', body)) status = 'Could not be scheduled';
    else {
      const when = new Date(at);
      // An overnight shift ends tomorrow.
      const day = when.getDate() === new Date().getDate() ? 'Today' : 'Tomorrow';
      status = `${day} at ${store.minutesToTime(when.getHours() * 60 + when.getMinutes())}`;
    }
  }
  $('end-reminder-status').textContent = status;
}

// One row for both permissions: it asks for the first one still missing.
function renderPermissionRow() {
  const notify = bridge.hasNotificationPermission();
  const granted = notify && bridge.schedulesExactly();
  let label = 'Turn on reminders';
  let detail = 'Needs notifications and precise alarms.';
  let button = 'Allow';

  if (granted) {
    label = 'Notifications allowed';
    detail = 'Including precise alarms';
    button = '';
  } else if (!bridge.canScheduleWhileClosed) {
    label = 'Reminders unavailable here';
    detail = 'They need precise alarms, which this browser doesn\'t have.';
    button = '';
  } else if (notify) {
    detail = 'Notifications are on. Now allow precise alarms.';
  } else if (notifPromptRefused) {
    detail = 'Notifications were denied. Turn them on in Android settings.';
    button = bridge.canOpenNotificationSettings ? 'Settings' : '';
  }

  $('reminder-perm-row').classList.toggle('granted', granted);
  $('reminder-perm-label').textContent = label;
  $('reminder-perm-detail').textContent = detail;
  $('btn-reminder-perm').textContent = button;
  $('btn-reminder-perm').hidden = !button;
}

// --- Dashboard Pane ---

export function renderDashboard() {
  renderOverhours();
  renderShiftFeed();
  initStartingBalance();
}

export function renderOverhours() {
  const balance = store.calcTotalOvertime();
  const totalEl = $('overhours-total');
  const badgeEl = $('overhours-badge');
  const initialEl = $('overhours-initial-label');
  const loggedEl = $('overhours-logged-label');

  const isPos = balance.totalMins >= 0;
  if (totalEl) {
    totalEl.textContent = balance.totalTime;
    totalEl.className = `overhours-value ${isPos ? 'positive' : 'negative'}`;
  }
  if (badgeEl) {
    badgeEl.textContent = balance.totalTime;
    badgeEl.className = `badge ${isPos ? 'positive' : 'negative'}`;
  }
  if (initialEl) initialEl.textContent = `Starting balance: ${balance.initialTime}`;
  if (loggedEl) loggedEl.textContent = `Logged: ${balance.loggedTime}`;

  const projection = $('overhours-projection');
  if (projection) {
    projection.hidden = balance.plannedCount === 0;
    const label = $('overhours-projection-label');
    if (label) label.textContent = `After ${balance.plannedCount} planned ${balance.plannedCount === 1 ? 'day' : 'days'}`;
    const delta = $('overhours-projection-delta');
    if (delta) delta.textContent = `(${balance.plannedTime})`;
    const value = $('overhours-projection-value');
    if (value) {
      value.textContent = balance.projectedTime;
      value.className = `projection-value ${balance.projectedMins >= 0 ? 'positive' : 'negative'}`;
    }
  }
}

function initStartingBalance() {
  const startingInput = $('dashboard-starting-balance');
  if (!startingInput) return;

  startingInput.value = store.settings.initialOvertime || '+00:00';
  startingInput.onchange = () => {
    const minutes = store.parseBalance(startingInput.value);
    if (minutes === null) {
      startingInput.value = store.settings.initialOvertime || '+00:00';
      toast('Use HH:MM, e.g. -02:15');
      return;
    }
    const val = store.minutesToTime(minutes, true);
    store.updateSetting('initialOvertime', val);
    startingInput.value = val;
    renderOverhours();
    toast('Starting balance updated');
  };
}

export function renderShiftFeed() {
  const feed = $('entries-feed');
  if (!feed) return;
  feed.textContent = '';
  const today = getTodayIso();
  const entries = store.entries.filter((e) => !store.isPlanned(e, today));
  // Nearest plan first.
  const planned = store.entries.filter((e) => store.isPlanned(e, today)).reverse();

  const upcoming = $('upcoming-section');
  const upcomingFeed = $('upcoming-feed');
  if (upcoming) upcoming.hidden = planned.length === 0;
  if (upcomingFeed) {
    upcomingFeed.textContent = '';
    planned.forEach((entry) => upcomingFeed.appendChild(createShiftRow(entry, { planned: true })));
  }
  const plannedChip = $('planned-chip');
  if (plannedChip) plannedChip.textContent = `${planned.length} planned`;

  const countChip = $('entry-count-chip');
  if (countChip) {
    countChip.textContent = `${entries.length} ${entries.length === 1 ? 'day' : 'days'}`;
  }

  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<span>✨</span>No work days logged yet. Track your hours in the <strong>Today</strong> tab.';
    feed.appendChild(empty);
    updatePendingSummary();
    return;
  }

  entries.forEach((entry) => feed.appendChild(createShiftRow(entry)));
  updatePendingSummary();
}

// The pending count is the point of this screen: what still has to go into Excel.
function pendingEntries() {
  const today = getTodayIso();
  return store.entries.filter((e) => !e.transferred && !store.isPlanned(e, today));
}

function updatePendingSummary() {
  const pendingCount = pendingEntries().length;
  const chip = $('pending-chip');
  if (chip) {
    chip.hidden = pendingCount === 0;
    chip.textContent = `${pendingCount} pending`;
  }
  const markAll = $('btn-mark-all');
  if (markAll) markAll.hidden = pendingCount === 0;
}

function createShiftRow(entry, { planned = false } = {}) {
  const row = document.createElement('div');
  row.className = `entry-item ${planned ? 'planned' : (entry.transferred ? 'transferred' : 'pending')}`;
  row.dataset.date = entry.date;
  row.dataset.id = entry.id;

  const entryType = store.normalizeEntryType(entry.type);
  const fullLeave = store.isFullLeave(entry);
  const halfLeave = store.isHalfLeave(entry);
  const netTime = fullLeave ? '—' : store.calcNetDuration(entry.startTime, entry.endTime, entry.breakTime);
  const overtimeMins = store.calcDayOvertimeMinutes(entry, store.settings.dailyTargetTime);
  const overtimeStr = store.minutesToTime(overtimeMins, true);
  const isPos = overtimeMins >= 0;

  // A planned day hasn't happened, so it can't be in the spreadsheet yet.
  if (planned) {
    const cal = document.createElement('span');
    cal.className = 'entry-cal';
    cal.setAttribute('aria-hidden', 'true');
    cal.textContent = '🗓️';
    row.appendChild(cal);
  }

  // Round checkbox: filled once the shift is in the spreadsheet.
  const check = document.createElement('button');
  check.type = 'button';
  check.className = 'entry-check';
  check.setAttribute('role', 'checkbox');
  check.setAttribute('aria-checked', String(!!entry.transferred));
  check.setAttribute('aria-label', `Transferred to spreadsheet — ${formatDate(entry.date, false)}`);
  check.onclick = () => {
    const updated = store.toggleTransferred(entry.id);
    if (!updated) return;
    row.classList.toggle('transferred', updated.transferred);
    row.classList.toggle('pending', !updated.transferred);
    check.setAttribute('aria-checked', String(updated.transferred));
    pill.hidden = updated.transferred;
    updatePendingSummary();
  };
  if (!planned) row.appendChild(check);

  // Main tappable area opens the editor sheet for this day.
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'entry-open';
  open.onclick = () => openSheet(entry.date);

  const main = document.createElement('div');
  main.className = 'entry-main';

  const headerRow = document.createElement('div');
  headerRow.className = 'entry-header-row';

  const dateEl = document.createElement('span');
  dateEl.className = 'entry-date';
  dateEl.textContent = formatDate(entry.date, true);
  headerRow.appendChild(dateEl);

  if (halfLeave) {
    const halfPill = document.createElement('span');
    halfPill.className = `type-pill type-${entryType}`;
    halfPill.textContent = HALF_DAY_LABELS[entryType] || '½ Day off';
    headerRow.appendChild(halfPill);
  }

  const pill = document.createElement('span');
  pill.className = planned ? 'planned-pill' : 'pending-pill';
  pill.textContent = planned ? 'Planned' : 'Pending';
  pill.hidden = !planned && !!entry.transferred;
  headerRow.appendChild(pill);

  const timesRow = document.createElement('div');
  timesRow.className = 'entry-times-row';
  if (fullLeave) {
    const typePill = document.createElement('span');
    typePill.className = `type-pill type-${entryType}`;
    typePill.textContent = DAY_TYPE_LABELS[entryType] || 'Day off';
    timesRow.appendChild(typePill);
  } else {
    timesRow.innerHTML = `
      <span><strong>${entry.startTime}</strong>–<strong>${entry.endTime}</strong></span>
      <span>·</span>
      <span>Break <strong>${entry.breakTime}</strong></span>
    `;
  }

  main.appendChild(headerRow);
  main.appendChild(timesRow);

  const issues = store.limitIssues(entry);
  if (issues.length) {
    const limitRow = document.createElement('div');
    limitRow.className = 'entry-limits';
    limitRow.append(...issues.map((issue) => {
      const mark = document.createElement('span');
      mark.textContent = `⚠ ${issue.short}`;
      return mark;
    }));
    main.appendChild(limitRow);
  }
  open.appendChild(main);

  const side = document.createElement('div');
  side.className = 'entry-side';
  const netBadge = document.createElement('div');
  netBadge.className = 'entry-net-badge';
  const neutral = fullLeave && overtimeMins === 0;
  const badgeClass = neutral ? 'badge' : `badge ${isPos ? 'positive' : 'negative'}`;
  netBadge.innerHTML = `
    <span class="entry-net-time">${netTime}</span>
    <span class="${badgeClass}">${overtimeStr}</span>
  `;
  side.appendChild(netBadge);
  open.appendChild(side);

  row.appendChild(open);
  return row;
}

export function setupDashboardEvents() {
  $('btn-mark-all')?.addEventListener('click', () => {
    const pendingIds = pendingEntries().map((e) => e.id);
    if (!pendingIds.length) return;
    pendingIds.forEach((id) => store.setTransferred(id, true));
    renderShiftFeed();
    toast('All marked transferred', 'Undo', () => {
      pendingIds.forEach((id) => store.setTransferred(id, false));
      renderShiftFeed();
    });
  });
}

// --- Settings Pane ---

const LIMIT_SWITCHES = {
  'setting-max-enabled': { key: 'maxDailyEnabled', group: 'max-daily-group' },
  'setting-break-check': { key: 'breakCheckEnabled' },
  'setting-rest-enabled': { key: 'restCheckEnabled', group: 'min-rest-group' }
};

// A switched-off limit hides its stepper.
function renderLimitSettings() {
  Object.entries(LIMIT_SWITCHES).forEach(([id, { key, group }]) => {
    const on = !!store.settings[key];
    const toggle = $(id);
    if (toggle) toggle.checked = on;
    if (group && $(group)) $(group).hidden = !on;
  });
  fields.maxDaily?.set(store.settings.maxDailyTime);
  fields.minRest?.set(store.settings.minRestTime);
  renderSettingsWarnings();
}

function renderSettingsWarnings() {
  showWarnings($('target-limits'), store.checkDailyTarget());
  showWarnings($('default-limits'), store.checkDefaultTimes());
}

export function initSettings() {
  fields.settingTarget?.set(store.settings.dailyTargetTime || '08:00');
  $('setting-reminder-enabled').checked = !!store.settings.reminderEnabled;
  fields.reminderLead?.set(store.minutesToTime(parseInt(store.settings.reminderLeadMinutes, 10) || 0));
  syncReminder();
  fields.settingStart?.set(store.settings.defaultStartTime || '08:30');
  fields.settingEnd?.set(store.settings.defaultEndTime || '17:00');
  fields.settingBreak?.set(store.settings.defaultBreakTime || '00:30');

  renderWorkingDays();
  renderLimitSettings();
  renderThemeSegments();
  renderDateFormats();
  applyAccent(store.settings.themeAccent || '#3b82f6');
}

export function setupSettingsEvents() {
  fields.settingTarget = attachTimeField($('stepper-setting-target'), {
    mode: 'duration',
    onCommit: (value) => {
      store.updateSetting('dailyTargetTime', value);
      renderSettingsWarnings();
      updateTodayPreview();
      updateSheetPreview();
      renderOverhours();
      renderShiftFeed();
      toast('Target updated');
    }
  });

  fields.settingStart = attachTimeField($('stepper-setting-start'), {
    mode: 'clock',
    onCommit: (value) => {
      store.updateSetting('defaultStartTime', value);
      renderSettingsWarnings();
    }
  });
  fields.settingEnd = attachTimeField($('stepper-setting-end'), {
    mode: 'clock',
    onCommit: (value) => {
      store.updateSetting('defaultEndTime', value);
      renderSettingsWarnings();
    }
  });
  fields.settingBreak = attachTimeField($('stepper-setting-break'), {
    mode: 'duration',
    onCommit: (value) => {
      store.updateSetting('defaultBreakTime', value);
      renderSettingsWarnings();
    }
  });

  // --- Working time limits ---
  const refreshLimits = () => {
    renderLimitSettings();
    updateTodayPreview();
    updateSheetPreview();
  };
  Object.entries(LIMIT_SWITCHES).forEach(([id, { key }]) => {
    $(id)?.addEventListener('change', (e) => {
      store.updateSetting(key, e.target.checked);
      refreshLimits();
    });
  });
  fields.maxDaily = attachTimeField($('stepper-max-daily'), {
    mode: 'duration',
    max: 24 * 60,
    onCommit: (value) => {
      store.updateSetting('maxDailyTime', value);
      refreshLimits();
    }
  });
  fields.minRest = attachTimeField($('stepper-min-rest'), {
    mode: 'duration',
    max: 24 * 60,
    onCommit: (value) => {
      store.updateSetting('minRestTime', value);
      refreshLimits();
    }
  });

  // --- Reminders ---
  fields.reminderLead = attachTimeField($('stepper-reminder-lead'), {
    mode: 'duration',
    step: 5,
    max: 4 * 60,
    onCommit: (value) => {
      store.updateSetting('reminderLeadMinutes', store.timeToMinutes(value));
      syncReminder();
    }
  });

  const reminderToggle = $('setting-reminder-enabled');
  reminderToggle?.addEventListener('change', () => {
    store.updateSetting('reminderEnabled', reminderToggle.checked);
    syncReminder();
    toast(reminderToggle.checked ? 'Reminder on' : 'Reminder off');
  });

  $('btn-reminder-perm')?.addEventListener('click', () => {
    if (bridge.hasNotificationPermission()) bridge.requestExactNotificationPermission();
    else if (notifPromptRefused) bridge.openNotificationSettings();
    else bridge.requestNotificationPermission();
    syncReminder();
  });

  addEventListener('app2:alarmperm', () => syncReminder());

  addEventListener('app2:notifperm', (e) => {
    if (!e.detail?.granted) {
      notifPromptRefused = true;
      toast('Notifications not allowed');
    } else {
      notifPromptRefused = false;
    }
    syncReminder();
  });

  // Coming back from the system settings screen must not leave a stale "blocked" row.
  const recheckPermission = () => {
    if (bridge.hasNotificationPermission()) notifPromptRefused = false;
    syncReminder();
  };
  addEventListener('focus', recheckPermission);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') recheckPermission();
  });

  document.querySelectorAll('#working-days .segment').forEach((btn) => {
    btn.onclick = () => {
      const day = parseInt(btn.dataset.day, 10);
      const current = store.normalizeWorkingDays(store.settings.workingDays);
      const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
      store.updateSetting('workingDays', store.normalizeWorkingDays(next));
      renderWorkingDays();
      // Every badge can flip sign, so the feed has to be rebuilt, not just the total.
      updateTodayPreview();
      updateSheetPreview();
      renderOverhours();
      renderShiftFeed();
      toast('Working days updated');
    };
  });

  $('btn-date-format')?.addEventListener('click', () => {
    setDateFormatOpen($('date-format-list')?.hidden ?? false);
  });
  document.querySelectorAll('#date-format-list .option-row').forEach((row) => {
    row.onclick = () => {
      store.updateSetting('dateFormat', store.normalizeDateFormat(row.dataset.format));
      renderDateFormats();
      setDateFormatOpen(false);
      // Every visible date follows the setting.
      const dateChip = $('today-date-chip');
      if (dateChip) dateChip.textContent = formatDate(getTodayIso(), true);
      renderShiftFeed();
    };
  });

  document.querySelectorAll('#theme-segmented .segment').forEach((seg) => {
    seg.onclick = () => {
      store.updateSetting('theme', seg.dataset.theme);
      applyTheme(seg.dataset.theme);
      renderThemeSegments();
    };
  });

  initSwatches();

  $('btn-delete-entries')?.addEventListener('click', async () => {
    const choice = await askDeleteEntries();
    if (!choice) return;
    store.removeEntries(choice.list);
    store.adjustStartingBalance(choice.carried);
    syncReminder();
    initTodayEditor();
    renderDashboard();
    toast(`${dayCount(choice.list.length)} deleted`);
  });
}

// --- Theme ---

const THEME_MEDIA = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: dark)')
  : null;
let activeThemeMode = 'auto';
let hostListenersBound = false;

function resolvedTheme(mode = activeThemeMode) {
  if (mode === 'light' || mode === 'dark') return mode;
  return THEME_MEDIA?.matches ? 'dark' : 'light';
}

function themePayload() {
  return { theme: resolvedTheme(), followSystem: activeThemeMode === 'auto' };
}

export function applyTheme(mode) {
  activeThemeMode = mode === 'light' || mode === 'dark' ? mode : 'auto';
  const root = document.documentElement;
  if (activeThemeMode === 'light' || activeThemeMode === 'dark') root.dataset.theme = activeThemeMode;
  else delete root.dataset.theme;
  bridge.hostSettings.syncTheme(resolvedTheme(), activeThemeMode === 'auto');
}

// Whether the host supplies only the file pickers, leaving the backup screen to this app.
let ownsBackup = false;

function bindHostListeners() {
  if (hostListenersBound) return;
  hostListenersBound = true;
  THEME_MEDIA?.addEventListener?.('change', () => {
    if (activeThemeMode === 'auto') {
      bridge.hostSettings.syncTheme(resolvedTheme(), true);
    }
  });
  const backup = createBackupDialog({
    hostSettings: bridge.hostSettings, toast, beforeRestore: flushSave,
    classes: {
      sheet: 'sheet backup-sheet', sheetBody: 'sheet-inner', handle: 'sheet-handle',
      dialog: 'confirm-dialog', body: 'confirm-inner', actions: 'row', secondary: 'btn btn-ghost', danger: 'btn btn-danger'
    }
  });
  if (bridge.hostSettings.available) backup.report();
  $('btn-host-backup')?.addEventListener('click', () => {
    if (ownsBackup) backup.open();
    else bridge.hostSettings.openBackup(themePayload()).catch((err) => toast(err.message));
  });
  const updateScreens = createUpdates({ updates: bridge.updates, name: 'Working Hours', toast, beforeInstall: flushSave });
  updateScreens.start();
  updateScreens.attachPull({
    target: $('pane-today'),
    enabled: () => store.settings.pullToCheckUpdates !== false
  });
  $('btn-host-updates')?.addEventListener('click', () => {
    updateScreens.open().catch((err) => toast(err.message));
  });
  $('pull-to-check-updates')?.addEventListener('change', (e) => {
    store.updateSetting('pullToCheckUpdates', e.target.checked);
  });
  const syncAll = () => {
    syncReminder();
    refreshHostSettings();
  };
  window.addEventListener('app2:settings', syncAll);
  window.addEventListener('chimera:settings', syncAll);
  window.addEventListener('app2:updates', refreshHostSettings);
  window.addEventListener('app2:notifperm', syncAll);
  window.addEventListener('app2:alarmperm', syncAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshHostSettings();
  });
}

export async function refreshHostSettings() {
  bindHostListeners();
  const card = $('host-settings-card');
  const backupBtn = $('btn-host-backup');
  const updatesBtn = $('btn-host-updates');
  const updatesSub = $('host-updates-sub');
  const updatesBadge = $('host-updates-badge');
  const pullRow = $('pull-to-check-updates-row');
  const pullToggle = $('pull-to-check-updates');
  if (!card) return;

  let anyVisible = false;
  if (bridge.hostSettings.available) {
    try {
      const status = await bridge.hostSettings.status();
      ownsBackup = status.dataBackup === true;
      if (backupBtn) {
        const showBackup = Boolean(status.backup);
        backupBtn.hidden = !showBackup;
        if (showBackup) anyVisible = true;
      }
    } catch {
      if (backupBtn) backupBtn.hidden = true;
    }
  } else {
    if (backupBtn) backupBtn.hidden = true;
  }

  if (updatesBtn) {
    updatesBtn.hidden = !bridge.updates.available;
    if (pullRow) pullRow.hidden = !bridge.updates.available;
    if (pullToggle) pullToggle.checked = store.settings.pullToCheckUpdates !== false;
    if (bridge.updates.available) {
      anyVisible = true;
      const updateInfo = await bridge.updates.status().catch(() => null);
      if (updatesSub) {
        if (updateInfo?.availableVersion) updatesSub.textContent = `App update v${updateInfo.availableVersion} available`;
        else if (updateInfo?.hostAvailableVersion) updatesSub.textContent = `App² v${updateInfo.hostAvailableVersion} available`;
        else if (updateInfo?.version) updatesSub.textContent = `Version ${updateInfo.version}`;
        else updatesSub.textContent = 'Check for subapp or App² updates';
      }
      if (updatesBadge) updatesBadge.hidden = !(updateInfo?.availableVersion || updateInfo?.hostAvailableVersion);
    }
  }
  card.hidden = !anyVisible;
}

const DATE_FORMAT_NAMES = { de: 'German', 'en-GB': 'British', 'en-US': 'US', iso: 'ISO' };

function setDateFormatOpen(open) {
  const toggle = $('btn-date-format');
  const list = $('date-format-list');
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
  if (list) list.hidden = !open;
}

function renderDateFormats() {
  const current = store.normalizeDateFormat(store.settings.dateFormat);
  const today = getTodayIso();
  const name = $('date-format-name');
  if (name) name.textContent = DATE_FORMAT_NAMES[current];
  const example = $('date-format-example');
  if (example) example.textContent = formatDate(today, true, current);
  document.querySelectorAll('#date-format-list .option-row').forEach((row) => {
    const isActive = row.dataset.format === current;
    row.classList.toggle('active', isActive);
    row.setAttribute('aria-checked', String(isActive));
    const example = row.querySelector('.option-example');
    if (example) example.textContent = formatDate(today, true, row.dataset.format);
  });
}

function renderThemeSegments() {
  const current = store.settings.theme || 'auto';
  document.querySelectorAll('#theme-segmented .segment').forEach((seg) => {
    const isActive = seg.dataset.theme === current;
    seg.classList.toggle('active', isActive);
    seg.setAttribute('aria-checked', String(isActive));
  });
}

export function renderWorkingDays() {
  const days = store.normalizeWorkingDays(store.settings.workingDays);
  document.querySelectorAll('#working-days .segment').forEach((btn) => {
    const isWorking = days.includes(parseInt(btn.dataset.day, 10));
    btn.classList.toggle('active', isWorking);
    btn.setAttribute('aria-pressed', String(isWorking));
  });
}

export function applyAccent(hex) {
  document.documentElement.style.setProperty('--accent', hex);
  document.querySelectorAll('.swatch').forEach((el) => {
    el.classList.toggle('selected', el.dataset.hex === hex);
  });
}

export function initSwatches() {
  const wrap = $('swatches');
  if (!wrap) return;
  wrap.textContent = '';
  ACCENTS.forEach((hex) => {
    const swatch = document.createElement('button');
    swatch.type = 'button';
    swatch.className = 'swatch';
    swatch.style.background = hex;
    swatch.dataset.hex = hex;
    swatch.setAttribute('aria-label', `Accent ${hex}`);
    swatch.onclick = () => {
      store.updateSetting('themeAccent', hex);
      applyAccent(hex);
    };
    wrap.appendChild(swatch);
  });
  applyAccent(store.settings.themeAccent || '#3b82f6');
}

// Aliases for compatibility
export const renderAll = () => {
  initTodayEditor();
  renderDashboard();
  initSettings();
};
export const renderExcelTransfer = renderDashboard;
export const renderTrackerWeek = initTodayEditor;
export const renderSettings = initSettings;
