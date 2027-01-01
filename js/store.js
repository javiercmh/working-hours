// store.js — Data persistence, overtime calculations, and settings for Working Hours.
// Talks to bridge.js; never touches the DOM. See AGENTS.md for platform rules.

import * as bridge from './bridge.js';

const ENTRIES_FILE = 'data/entries.json';
const SETTINGS_FILE = 'data/settings.json';

export const DEFAULT_SETTINGS = {
  defaultStartTime: '08:30',
  defaultEndTime: '17:00',
  defaultBreakTime: '00:30',
  dailyTargetTime: '08:00',
  workingDays: [1, 2, 3, 4, 5],
  initialOvertime: '+00:00',
  themeAccent: '#3b82f6',
  theme: 'auto',
  dateFormat: 'de',
  reminderEnabled: true,
  reminderLeadMinutes: 15,
  // Working time limits, defaulting to the German Working Hours Act (ArbZG §3–§5).
  maxDailyEnabled: true,
  maxDailyTime: '10:00',
  breakCheckEnabled: true,
  restCheckEnabled: true,
  minRestTime: '11:00',
  pullToCheckUpdates: true
};

// How dates are shown: German 29.12.2026, British 29/12/2026, US 12/29/2026, ISO 2026-12-29.
export const DATE_FORMATS = ['de', 'en-GB', 'en-US', 'iso'];

export function normalizeDateFormat(value) {
  return DATE_FORMATS.includes(value) ? value : DEFAULT_SETTINGS.dateFormat;
}

export const ENTRY_TYPES = ['work', 'holiday', 'sick', 'timeoff'];

export function normalizeEntryType(type) {
  return type === 'holiday' || type === 'sick' || type === 'timeoff' ? type : 'work';
}

/**
 * Leave types offer Full day / Half day, and a full day has no times.
 * Holiday and sick are neutral; time off is paid from the overtime balance.
 */
export function isLeaveType(type) {
  return type === 'holiday' || type === 'sick' || type === 'timeoff';
}

/**
 * Only holiday and time off can be half days. Sick leave counts in whole days: going
 * home sick during the day is a full sick day.
 */
export function supportsHalfDay(type) {
  return type === 'holiday' || type === 'timeoff';
}

/** True for time off taken from the overtime balance (Zeitausgleich). */
export function isTimeOffType(type) {
  return type === 'timeoff';
}

export function isFullLeave(entry) {
  return !!entry && isLeaveType(entry.type) && !(supportsHalfDay(entry.type) && entry.halfDay);
}

export function isHalfLeave(entry) {
  return !!entry && supportsHalfDay(entry.type) && !!entry.halfDay;
}

export let entries = [];
export let settings = { ...DEFAULT_SETTINGS };

// --- Date Helpers ---

/**
 * Formats a Date as a local "YYYY-MM-DD" string.
 * Never use toISOString() for this — it converts to UTC, so after midnight in
 * UTC+X the app would log to the previous day.
 */
export function localIso(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// --- Time Parsing & Math (HH:MM) ---

/**
 * Parses "HH:MM" (or "±HH:MM", or bare integer minutes) into integer minutes.
 * Handles "+01:30" -> 90, "-02:15" -> -135, "08:00" -> 480.
 */
export function timeToMinutes(str) {
  if (!str) return 0;
  if (typeof str === 'number') return isNaN(str) ? 0 : str;
  const s = String(str).trim();
  const isNegative = s.startsWith('-');
  const clean = s.replace(/^[+-]/, '');
  const parts = clean.split(':');
  if (parts.length >= 2) {
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    const total = h * 60 + m;
    return isNegative ? -total : total;
  }
  const rawNum = parseInt(clean, 10);
  if (!isNaN(rawNum)) {
    return isNegative ? -rawNum : rawNum;
  }
  return 0;
}

/**
 * Formats integer minutes into "HH:MM" or "±HH:MM".
 */
export function minutesToTime(totalMins, showSign = false) {
  const mins = Math.round(totalMins || 0);
  const isNegative = mins < 0;
  const abs = Math.abs(mins);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  const padH = String(h).padStart(2, '0');
  const padM = String(m).padStart(2, '0');
  const timeStr = `${padH}:${padM}`;

  if (showSign) {
    return isNegative ? `-${timeStr}` : `+${timeStr}`;
  }
  return timeStr;
}

/**
 * Calculates net worked minutes: (endTime - startTime) - breakTime.
 * Supports overnight shifts where endTime <= startTime, including an end of 00:00.
 */
export function calcNetMinutes(startTime, endTime, breakTime) {
  const start = timeToMinutes(startTime);
  let end = timeToMinutes(endTime);
  const brk = timeToMinutes(breakTime);

  if (end <= start && start !== 0) {
    end += 24 * 60; // Overnight shift
  }

  const gross = Math.max(0, end - start);
  return Math.max(0, gross - brk);
}

/**
 * Calculates net worked duration formatted as "HH:MM".
 */
/**
 * Returns true when the shift crosses midnight (end lands on the next day).
 */
export function isOvernight(startTime, endTime) {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  return end <= start && start !== 0;
}

export function calcNetDuration(startTime, endTime, breakTime) {
  return minutesToTime(calcNetMinutes(startTime, endTime, breakTime));
}

/**
 * Coerces a stored workingDays value into unique day indices (0 = Sunday .. 6 = Saturday).
 * An empty array is a valid choice (every day off); anything unusable falls back to Mon-Fri.
 */
export function normalizeWorkingDays(value) {
  if (!Array.isArray(value)) return [...DEFAULT_SETTINGS.workingDays];
  const days = value
    .map((d) => parseInt(d, 10))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return [...new Set(days)].sort((a, b) => a - b);
}

/**
 * True when the given "YYYY-MM-DD" date falls on a configured working day.
 * An unparseable date is treated as a working day so the target still applies.
 */
export function isWorkingDay(dateStr) {
  const parts = String(dateStr || '').split('-');
  if (parts.length !== 3) return true;

  const d = new Date(
    parseInt(parts[0], 10),
    parseInt(parts[1], 10) - 1,
    parseInt(parts[2], 10)
  );
  if (isNaN(d.getTime())) return true;

  return normalizeWorkingDays(settings.workingDays).includes(d.getDay());
}

/**
 * Target minutes for one day: the daily target on working days, 0 on non-working days.
 * Holiday: 0 for a full day, half the target for a half day. Sick: always 0 (whole days only).
 * Time off keeps the full target, so the hours not worked come out of the balance.
 */
export function dayTargetMinutes(dateStr, dailyTargetTime = null, { type = 'work', halfDay = false } = {}) {
  if (!isWorkingDay(dateStr)) return 0;
  const entryType = normalizeEntryType(type);
  const base = timeToMinutes(dailyTargetTime || settings.dailyTargetTime || '08:00');
  if (isTimeOffType(entryType)) return base;
  if (entryType === 'holiday' && halfDay) return Math.round(base / 2);
  if (isLeaveType(entryType)) return 0;
  return base;
}

/**
 * Calculates daily overtime minutes relative to that day's target.
 * Full-day holiday and sick days are neutral (0 overtime impact).
 * Half-day holidays compare worked hours against half the daily target.
 * Full-day time off counts as minus the target; half-day time off compares worked
 * hours against the full target.
 */
export function calcDayOvertimeMinutes(entry, dailyTargetTime = null) {
  if (!entry) return 0;
  const fullLeave = isFullLeave(entry);
  if (fullLeave && !isTimeOffType(entry.type)) return 0;
  const target = dayTargetMinutes(entry.date, dailyTargetTime, entry);
  const net = fullLeave ? 0 : calcNetMinutes(entry.startTime, entry.endTime, entry.breakTime);
  return net - target;
}

/**
 * Splits a holiday or time-off day's full target into the parts shown as a bar:
 * `work` (worked time within the target), `short` (target hours neither worked nor
 * covered), `holiday` / `timeoff` (what covers the rest) and `extra` (worked beyond it).
 * Returns null where no bar applies: work and sick days, or a day with no target.
 */
export function daySplit(entry, dailyTargetTime = null) {
  if (!entry) return null;
  const type = normalizeEntryType(entry.type);
  if (type !== 'holiday' && type !== 'timeoff') return null;
  if (!isWorkingDay(entry.date)) return null;
  const target = timeToMinutes(dailyTargetTime || settings.dailyTargetTime || '08:00');
  if (target <= 0) return null;

  const full = isFullLeave(entry);
  const net = full ? 0 : calcNetMinutes(entry.startTime, entry.endTime, entry.breakTime);
  // Holiday covers a fixed share; time off covers whatever isn't worked.
  const covered = type === 'holiday' ? (full ? target : Math.round(target / 2)) : Math.max(0, target - net);
  const toWork = target - covered;
  const work = Math.min(net, toWork);
  const parts = [
    { kind: 'work', mins: work },
    { kind: 'short', mins: toWork - work },
    { kind: type, mins: covered },
    { kind: 'extra', mins: Math.max(0, net - toWork) }
  ].filter((part) => part.mins > 0);

  return { target, parts, dayMins: calcDayOvertimeMinutes(entry, dailyTargetTime) };
}

/**
 * A planned entry lies after today. It is shown under Upcoming, kept out of the
 * balance and the spreadsheet queue, and becomes a normal entry when its day arrives.
 */
export function isPlanned(entry, today = localIso()) {
  return !!entry && (entry.date || '') > today;
}

/**
 * Calculates overall overtime balance: starting balance + sum of daily overtime
 * up to and including today. Planned (future) entries only feed the projected balance.
 * Untracked days are completely ignored (not in entries, so 0 penalty).
 */
export function calcTotalOvertime(today = localIso()) {
  const initialMins = timeToMinutes(settings.initialOvertime || '+00:00');
  let loggedOvertimeMins = 0;
  let plannedMins = 0;
  let plannedCount = 0;
  entries.forEach((entry) => {
    const mins = calcDayOvertimeMinutes(entry, settings.dailyTargetTime);
    if (isPlanned(entry, today)) {
      plannedMins += mins;
      plannedCount += 1;
    } else {
      loggedOvertimeMins += mins;
    }
  });
  const totalMins = initialMins + loggedOvertimeMins;
  const projectedMins = totalMins + plannedMins;

  return {
    totalMins,
    totalTime: minutesToTime(totalMins, true),
    initialTime: minutesToTime(initialMins, true),
    loggedTime: minutesToTime(loggedOvertimeMins, true),
    plannedCount,
    plannedMins,
    plannedTime: minutesToTime(plannedMins, true),
    projectedMins,
    projectedTime: minutesToTime(projectedMins, true)
  };
}

/** Minutes these entries add to the balance today. Planned days add nothing yet. */
export function countedOvertimeMinutes(list, today = localIso()) {
  return list.reduce(
    (sum, entry) => (isPlanned(entry, today) ? sum : sum + calcDayOvertimeMinutes(entry, settings.dailyTargetTime)),
    0
  );
}

/**
 * Reads a typed balance such as "14", "+14:30" or "-02:15" into minutes. A bare number is
 * hours and an empty field is zero. Returns null for anything else.
 */
export function parseBalance(text) {
  const clean = String(text).trim().replace('\u2212', '-');
  if (!clean) return 0;
  const match = /^([+-])?(\d+)(?::([0-5]\d))?$/.exec(clean);
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3] || 0);
  return match[1] === '-' ? -minutes : minutes;
}

/** Moves the starting balance, so that deleted days can stay part of the total. */
export function adjustStartingBalance(minutes) {
  updateSetting('initialOvertime', minutesToTime(timeToMinutes(settings.initialOvertime) + minutes, true));
}

/**
 * Projected balance if the entry for `date` were replaced by `draft` (unsaved editor state).
 */
export function projectedWithDraft(draft) {
  const current = calcTotalOvertime();
  const existing = findEntryByDate(draft.date);
  const existingMins = existing ? calcDayOvertimeMinutes(existing, settings.dailyTargetTime) : 0;
  return current.projectedMins - existingMins + calcDayOvertimeMinutes(draft, settings.dailyTargetTime);
}

/**
 * Epoch milliseconds at which to remind, `leadMinutes` before an entry's end time.
 * Returns null when the entry is a full-day holiday/sick/time-off day or has no usable end time.
 * Overnight shifts end the next day.
 */
export function reminderTimestamp(entry, leadMinutes = 15) {
  if (!entry || isFullLeave(entry) || !entry.date || !entry.endTime) return null;
  const parts = String(entry.date).split('-');
  if (parts.length !== 3) return null;

  const at = new Date(
    parseInt(parts[0], 10),
    parseInt(parts[1], 10) - 1,
    parseInt(parts[2], 10),
    0, 0, 0, 0
  );
  const endMins = timeToMinutes(entry.endTime) + (isOvernight(entry.startTime, entry.endTime) ? 24 * 60 : 0);
  at.setMinutes(endMins - (parseInt(leadMinutes, 10) || 0));
  const stamp = at.getTime();
  return isNaN(stamp) ? null : stamp;
}

// --- Working time limits ---

// ArbZG §4: more than 6 h of work needs 30 min of break, more than 9 h needs 45 min.
const BREAK_RULES = [
  { over: 9 * 60, needed: 45 },
  { over: 6 * 60, needed: 30 }
];

function shiftInstant(date, minutes) {
  const [y, m, d] = String(date).split('-').map((n) => parseInt(n, 10));
  // Wall-clock fields, so a clock change in between is counted as real elapsed time.
  return new Date(y, m - 1, d, 0, minutes);
}

/** The latest earlier-dated entry that has working times, or null. */
function previousShift(date) {
  let found = null;
  entries.forEach((e) => {
    if (e.date >= date || isFullLeave(e) || !e.startTime || !e.endTime) return;
    if (!found || e.date > found.date) found = e;
  });
  return found;
}

// The daily maximum and break rules, from a day's times alone.
function timeIssues(startTime, endTime, breakTime) {
  const issues = [];
  const start = timeToMinutes(startTime);
  const brk = timeToMinutes(breakTime);
  const net = calcNetMinutes(startTime, endTime, breakTime);

  const max = timeToMinutes(settings.maxDailyTime);
  if (settings.maxDailyEnabled && max > 0 && net > max) {
    const latestEnd = minutesToTime((start + brk + max) % (24 * 60));
    issues.push({
      short: `Over ${minutesToTime(max)}`,
      text: `Over the ${minutesToTime(max)} daily maximum · end by ${latestEnd}`
    });
  }

  if (settings.breakCheckEnabled) {
    const rule = BREAK_RULES.find((r) => net > r.over);
    if (rule && brk < rule.needed) {
      issues.push({
        short: `Break under ${rule.needed} min`,
        text: `Over ${minutesToTime(rule.over)} of work needs a ${rule.needed} min break`
      });
    }
  }

  return issues;
}

/** Warnings for the default day in Settings. Rest between days needs real dates, so it is left out. */
export function checkDefaultTimes() {
  return timeIssues(settings.defaultStartTime, settings.defaultEndTime, settings.defaultBreakTime)
    .map((issue) => issue.text);
}

/** A warning when the daily target itself is above the daily maximum. */
export function checkDailyTarget() {
  const max = timeToMinutes(settings.maxDailyTime);
  if (!settings.maxDailyEnabled || max <= 0 || timeToMinutes(settings.dailyTargetTime) <= max) return [];
  return [`Your target is over the ${minutesToTime(max)} daily maximum`];
}

/**
 * One day's limit problems: `text` for the editors, `short` for a Dashboard row.
 * They are hints only: nothing is blocked, capped or changed in the balance.
 */
export function limitIssues(entry) {
  if (!entry?.date || isFullLeave(entry)) return [];
  const issues = timeIssues(entry.startTime, entry.endTime, entry.breakTime);
  const start = timeToMinutes(entry.startTime);

  const minRest = timeToMinutes(settings.minRestTime);
  const previous = settings.restCheckEnabled && minRest > 0 ? previousShift(entry.date) : null;
  if (previous) {
    const overnight = isOvernight(previous.startTime, previous.endTime) ? 24 * 60 : 0;
    const ended = shiftInstant(previous.date, timeToMinutes(previous.endTime) + overnight);
    const rest = Math.max(0, Math.round((shiftInstant(entry.date, start) - ended) / 60000));
    if (rest < minRest) {
      const earliest = new Date(ended.getTime() + minRest * 60000);
      const from = localIso(earliest) === entry.date
        ? ` · start from ${minutesToTime(earliest.getHours() * 60 + earliest.getMinutes())}`
        : '';
      issues.push({
        short: `Rest under ${minutesToTime(minRest)}`,
        text: `Only ${minutesToTime(rest)} rest since your last shift${from}`
      });
    }
  }

  return issues;
}

// --- Entries File Operations (data/entries.json) ---

export function loadEntries() {
  const raw = bridge.readFile(ENTRIES_FILE);
  if (!raw || !raw.trim()) {
    entries = [];
    return entries;
  }
  try {
    const parsed = JSON.parse(raw);
    entries = Array.isArray(parsed) ? parsed : [];
    // Normalize any legacy format entries
    entries.forEach((e) => {
      e.type = normalizeEntryType(e.type);
      if (supportsHalfDay(e.type) && e.halfDay) {
        e.halfDay = true;
      } else {
        delete e.halfDay;
      }
      if (e.breakMinutes !== undefined && !e.breakTime) {
        e.breakTime = minutesToTime(e.breakMinutes);
      }
      if (e.transferred === undefined) {
        e.transferred = false;
      }
    });
    sortEntries();
  } catch (err) {
    console.error(`[store] ${ENTRIES_FILE} parse error, initializing empty:`, err);
    entries = [];
  }
  return entries;
}

export function saveEntries() {
  sortEntries();
  bridge.writeFile(ENTRIES_FILE, entries);
}

function sortEntries() {
  // Sort descending by date, then by startTime
  entries.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.startTime || '').localeCompare(a.startTime || ''));
}

export function findEntryByDate(dateStr) {
  return entries.find((e) => e.date === dateStr) || null;
}

export function findEntryById(id) {
  return entries.find((e) => e.id === id) || null;
}

/**
 * Adds a new entry or updates an existing entry by id or date.
 * Preserves or sets the transferred status.
 */
export function addOrUpdateEntry({ id = null, date, type = 'work', halfDay = false, startTime, endTime, breakTime, transferred = undefined }) {
  const d = date || localIso();
  const entryType = normalizeEntryType(type);
  const isHalf = supportsHalfDay(entryType) && !!halfDay;
  const fullLeave = isLeaveType(entryType) && !isHalf;
  let existingIdx = id !== null ? entries.findIndex((e) => e.id === id) : -1;
  if (existingIdx === -1 && d) {
    existingIdx = entries.findIndex((e) => e.date === d);
  }

  const existing = existingIdx !== -1 ? entries[existingIdx] : null;
  const isTransferred = transferred !== undefined ? transferred : (existing?.transferred || false);

  const entryData = {
    id: existing?.id || id || `wh_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    date: d,
    type: entryType,
    ...(isHalf ? { halfDay: true } : {}),
    startTime: fullLeave ? '' : (startTime || settings.defaultStartTime || '09:00'),
    endTime: fullLeave ? '' : (endTime || settings.defaultEndTime || '18:00'),
    breakTime: fullLeave ? '' : (breakTime || settings.defaultBreakTime || '01:00'),
    transferred: isTransferred,
    createdAt: existing?.createdAt || Date.now(),
    // A running break timer survives edits to the day, but a full day off has no break.
    ...(!fullLeave && existing?.breakTimerStart ? { breakTimerStart: existing.breakTimerStart } : {})
  };

  if (existingIdx !== -1) {
    entries[existingIdx] = entryData;
  } else {
    entries.unshift(entryData);
  }

  saveEntries();
  return entryData;
}

// --- Break timer ---
// A running timer is only a start instant on its entry. Whole elapsed minutes are
// moved into `breakTime` and the anchor advances by the same amount, so it keeps
// counting while the app is closed and manual ±15 min edits never touch it.

export const MAX_BREAK_MINUTES = 12 * 60;

export function findRunningBreak() {
  return entries.find((e) => e.breakTimerStart) || null;
}

export function startBreakTimer(date, now = Date.now()) {
  const entry = findEntryByDate(date);
  if (!entry || isFullLeave(entry)) return null;
  entry.breakTimerStart = now;
  saveEntries();
  return entry;
}

/** Moves whole elapsed minutes into `breakTime`. Returns true when it changed. */
export function foldBreakTimer(entry, now = Date.now()) {
  if (!entry?.breakTimerStart) return false;
  const minutes = Math.floor(Math.max(0, now - entry.breakTimerStart) / 60000);
  if (!minutes) return false;
  entry.breakTime = minutesToTime(Math.min(MAX_BREAK_MINUTES, timeToMinutes(entry.breakTime) + minutes));
  entry.breakTimerStart += minutes * 60000;
  saveEntries();
  return true;
}

export function stopBreakTimer(entry, now = Date.now()) {
  if (!entry?.breakTimerStart) return null;
  foldBreakTimer(entry, now);
  delete entry.breakTimerStart;
  saveEntries();
  return entry;
}

export function setTransferred(id, value) {
  const entry = entries.find((e) => e.id === id);
  if (!entry) return null;
  entry.transferred = !!value;
  saveEntries();
  return entry;
}

export function toggleTransferred(id) {
  const entry = entries.find((e) => e.id === id);
  return entry ? setTransferred(id, !entry.transferred) : null;
}

/** Removes several entries at once, e.g. everything up to a date. */
export function removeEntries(list) {
  const gone = new Set(list);
  entries = entries.filter((e) => !gone.has(e));
  saveEntries();
}

export function removeEntry(id) {
  const index = entries.findIndex((e) => e.id === id);
  if (index === -1) return null;
  const [removed] = entries.splice(index, 1);
  saveEntries();
  return { entry: removed, index };
}

/** Puts a deleted entry back. It replaces whatever was logged for that day in the meantime. */
export function restoreEntry(entry, index) {
  entries = entries.filter((e) => e.date !== entry.date);
  entries.splice(index, 0, entry);
  saveEntries();
}

// --- Settings File Operations (data/settings.json) ---

export function loadSettings() {
  const raw = bridge.readFile(SETTINGS_FILE);
  if (!raw || !raw.trim()) {
    settings = { ...DEFAULT_SETTINGS };
    saveSettings(settings);
    return settings;
  }
  try {
    const parsed = JSON.parse(raw);
    settings = { ...DEFAULT_SETTINGS, ...parsed };
    settings.workingDays = normalizeWorkingDays(settings.workingDays);
    settings.dateFormat = normalizeDateFormat(settings.dateFormat);
    settings.pullToCheckUpdates = settings.pullToCheckUpdates !== false;
  } catch (err) {
    console.error(`[store] ${SETTINGS_FILE} parse error, using defaults:`, err);
    settings = { ...DEFAULT_SETTINGS };
  }
  return settings;
}

export function saveSettings(newSettings) {
  settings = { ...settings, ...newSettings };
  bridge.writeFile(SETTINGS_FILE, settings);
  return settings;
}

export function updateSetting(key, value) {
  settings[key] = value;
  bridge.writeFile(SETTINGS_FILE, settings);
  return settings;
}

// Aliases for compatibility
export const load = () => {
  loadSettings();
  return loadEntries();
};
export const save = saveEntries;


