# AGENTS.md — Working Hours Subapp Specification & Developer Guide

This document describes the **Working Hours** application — its features, user workflows, strict data schema, and internal code structure.

> For platform integration details, runtime contracts, bridge API references, and packaging instructions, refer to [`PACKAGING.md`](./PACKAGING.md).

---

## 1. App Description & Purpose

**Working Hours** (stylized as **Hours**) is an offline-first, mobile-optimized working hours, break, and overhours tracking application designed for fast daily timekeeping:
- **Today Tracker**: Dedicated interface to log today's working hours with 24h ±15 min time steppers for start, end, and break — plus a Work / Holiday / Sick / Time off selector (with Full day / Half day for holiday and time off).
- **Break Timer**: A ▶ / ■ button beside the Today card's break stepper counts the break up, starting from the value already in the field and showing seconds while it runs. The ±15 min buttons stay usable and then add or remove exactly 15 minutes (no snapping). The timer keeps counting while the app is closed, stops at midnight of its day, and is dropped if the day becomes a full day off. In App² on Android (host level 16) a running timer also shows as a silent notification with a **Stop** button; the stop time is collected the next time the app looks. The Shift Editor Sheet has no timer.
- **Holiday & Sick Days**: Days can be marked as `holiday` (full or half day) or `sick` (whole days only — going home sick during the day is a full sick day) in both the Today card and Shift Editor Sheet. Full-day leave hides the time steppers, counts as `+00:00` overtime, and skips the end-of-day reminder. A half-day holiday keeps the time steppers visible and halves that day's working target (e.g. `08:00` → `04:00`).
- **Time Off (Zeitausgleich)**: The `timeoff` type spends overtime. It shares the leave UI (Full day / Half day, no times on a full day, no reminder), but keeps the **full** daily target: a full day counts as minus the target (`-08:00`; `00:00` on a non-working day), and a half day compares the hours actually worked against the full target.
- **Day Split Bar**: Holiday and time-off days replace the net/overtime rows with a bar of the day's target, split into worked time, what covers the rest (holiday or overtime), and any shortfall or extra; the header shows the day's effect on the balance. On a half day the steppers read `Working from` / `Working until`, because they hold the part you work. Sick and work days keep the net/overtime rows.
- **Planned Days**: Any entry dated after today is *planned* — derived from `date > today`, never stored as a flag. Planned entries are left out of the total balance, the `Logged` figure, the day count, the pending counter and `Mark all transferred`; the Dashboard lists them under **Upcoming** (nearest first, no transfer checkbox) and shows the projected balance after them. When its date arrives, an entry becomes an ordinary pending row on its own. The editor sheet titles a future date `Plan a day` and shows the balance after saving it.
- **Autosave (today only)**: The Today card has no Save button — every committed change is written to disk immediately (debounced 250 ms, flushed on blur, tab switch, and app backgrounding), and the header chip reports the state as `✓` (saved), `•` (write pending), or `Not logged`. No timestamps, no status line. An entry is only created after a real user interaction, never on load.
- **Manual Save for Any Other Day**: The Shift Editor Sheet never autosaves, not even when it shows today. Edits live in the sheet until **Save**, which writes and closes; the button is ghost-styled while nothing has changed and turns primary once it does. Closing with unsaved edits (`✕ Close`, backdrop, Esc, Android back) asks `Discard unsaved changes?` first. Merely opening the sheet writes nothing.
- **Shift Editor Sheet**: A single bottom sheet (`<dialog id="sheet-editor">`) edits any day — opened from `Log another day` or by tapping a Dashboard row. It carries the date picker (shown in the chosen date format whatever the device language; future dates allowed, they become planned days), the steppers, the net preview, and per-entry delete with Undo (which replaces anything logged for that day since).
- **Dashboard & Spreadsheet Transfer**: Central dashboard displaying total overhours balance, an editable starting balance field, and a shift feed where **pending** (not yet in Excel) rows are the visually salient ones and transferred rows recede. Includes a pending counter and `Mark all transferred` with Undo. Planned days sit above it under **Upcoming**.
- **End-of-Day Reminder**: A notification a configurable number of minutes before today's end time (default 15, in 5 min steps). Only scheduled when today is actually logged. The Reminders card has a single permission row that asks for notifications, then exact-alarm access; the reminder controls stay hidden until both are allowed. Android reminders use the host's exact `AlarmManager` scheduler; browser previews have no exact alarms and show reminders as unavailable. There is deliberately no reminder for the daily maximum: without knowing whether the user has left, it would fire every day or never. The limit warning covers it.
- **Android Back** (`js/back.js`): closes the topmost dialog first (the Shift Editor Sheet asks about unsaved edits), then returns to **Today**. Only from Today does a further Back close the app.
- **Theme**: Auto / Light / Dark in Settings (`Auto` follows the system via `prefers-color-scheme`), the date format (German, British, US or ISO), plus the accent color swatches.
- **Working Time Limits**: Optional warnings in the Today card, the Shift Editor Sheet, on Dashboard rows (short marks, planned days included) and in Settings (default times against the maximum and break rules; daily target against the maximum), preset to the German Working Hours Act (ArbZG) and switched on by default: net work above a daily maximum (`10:00`, §3), a break shorter than 30 min over 6 h or 45 min over 9 h of net work (§4), and less than the minimum rest (`11:00`, §5) since the end of the latest earlier-dated shift (full days off are skipped). Exact limit values are fine. Warnings never block saving, cap hours, deduct breaks or change the balance. Not checked: the 8 h average over 6 months or 24 weeks, the 15 min minimum per break section, more than 6 h without a break (only the total break is stored), and sector or collective-agreement exceptions.
- **Deleting Days**: If the deleted day (or, in **Delete Entries…**, the chosen counted days together) adds something other than `00:00` to the total, a ticked **Keep … hours in my balance** checkbox offers to keep the total, moving those minutes into the starting balance; unticked, the total changes. Today, planned and `00:00` days are never moved, and deleting one of them alone asks nothing. Undo after deleting a single day reverses both.
- **Untracked Days Policy**: Overtime calculations strictly evaluate only explicitly logged shifts plus the starting balance. Missing or untracked days are completely ignored (never penalized as -8h) — including non-working days, which only ever count when a shift is actually logged on them.
- **Working Days**: Settings defines which weekdays are working days (default Mon–Fri). Days that are off have a daily target of `00:00`, so every logged minute on them counts as overtime. The day is decided by the entry's own `date`, so an overnight shift follows the rule of the day it started on.
- **Streamlined Settings**: Configurable daily target and default times (all as steppers), appearance, and a **Delete Entries…** button whose dialog deletes everything up to and including a date (yesterday at the latest, last month's end preselected) or everything except today, planned days included, and warns about days not yet in Excel.
- **File-Based Persistence**: All entries and configuration settings are saved as plain JSON files in `data/entries.json` and `data/settings.json` so they survive resets, are inspectable in `</>`, and are bundled in ZIP exports.

---

## 2. Application Architecture & Layering

The codebase strictly separates concerns into clean modules following a unidirectional dependency flow:

$$\text{UI (ui.js)} \longrightarrow \text{Store (store.js)} \longrightarrow \text{Bridge (bridge.js)}$$

| File | Module Role | Responsibility |
| :--- | :--- | :--- |
| `index.html` | UI Shell | Markup structure for Today (`#pane-today`), Dashboard (`#pane-dashboard`), and Settings (`#pane-settings`). |
| `css/style.css` | Styling | Light/dark design tokens, mobile-first layout, steppers, editor sheet, shift rows, and the `--sa-*` safe-area tokens (see [`PACKAGING.md`](./PACKAGING.md) §3.2). |
| `js/app.js` | Bootstrap | Application entry point, tab switching, and hiding the bottom bar only while the on-screen keyboard is visible. |
| `js/ui.js` | Presentation | DOM rendering, German date formatting, live net previews, autosave scheduling, the editor sheet, transfer checkboxes, theme application, and toast notifications. Never calls the bridge directly. |
| `js/bridge.js` | Host Bridge | Also wraps the scheduled-notification API (`scheduleNotification` / `cancelScheduledNotification`) and exact-alarm access. A `setTimeout` is used only in browser previews, where it lasts only while the page remains open. |
| `js/backup.js` | Presentation | The app’s own Backup & restore bottom sheet (laid out like App²’s native one) and restore confirmation over the host’s file pickers (`hostSettings.exportData`, `chooseRestore`, `applyRestore`). |
| `js/updates.js` | Presentation | The app’s own update banner and sheet (identical to the App² starter template’s): reviews and installs file and app updates, and finishes what is left after a reload or restart. Unsaved edits are flushed before installing. |
| `js/timefield.js` | Time Control | Reusable 24h `HH:MM` stepper (±15 min, snap-to-grid, hold-to-repeat, free typing). Replaces `<input type="time">`, whose 12h/24h format follows device locale. |
| `js/store.js` | Data & State | Business logic, `HH:MM` time math, overhours calculations, and file synchronization with `data/*.json`. |
| `js/back.js` | Navigation | Android Back: the one history entry kept while a dialog is open or another tab than Today is shown. |
| `js/bridge.js` | Host Bridge | Sole wrapper around `window.AndroidStorage` (with desktop browser fallback). |
| `data/entries.json`| Shifts Data | Persistent JSON storage for all daily shift records. |
| `data/settings.json`| App Settings | Persistent JSON storage for defaults, work targets, and the starting balance. |
| `manifest.json` | Packaging Metadata | App identity and file manifest (see [`PACKAGING.md`](./PACKAGING.md)). |

---

## 3. Data Schema & Persistence Rules

### ⚠️ Critical Standard: All Data & Settings Must Be File-Based
All domain records and application configuration **must be stored as plain JSON files in the `data/` directory**. Avoid storing app configuration in opaque `SharedPreferences` (`saveState`/`loadState`) so that settings and records are transparent, inspectable in the File Editor (`</>`), included in ZIP backups, and preserved in history snapshots.

### 3.1. Shift Entry Schema (`data/entries.json`)
The output visualization strictly tracks and displays these exact core fields in `HH:MM` format:
```json
[
  {
    "id": "wh_1724659200000",
    "date": "2026-08-25",
    "type": "work",
    "startTime": "08:30",
    "endTime": "17:00",
    "breakTime": "00:30",
    "transferred": false,
    "createdAt": 1724659200000
  }
]
```

- **`date`**: ISO date string (`YYYY-MM-DD`).
- **`date`** may lie in the future: such an entry is a planned day (see §1).
- **`type`**: `"work"` (default), `"holiday"`, `"sick"`, or `"timeoff"` (time off taken from the overtime balance).
- **`halfDay`**: Optional boolean (`true` only on half-day `"holiday"` / `"timeoff"` entries; omitted otherwise, and dropped from `"sick"` entries on load). For a holiday it halves the day's target; for time off the target stays full. Worked hours are recorded either way.
- **`startTime`**: Shift start time in `HH:MM` (24h format), or `""` for full-day holiday/sick/time-off entries.
- **`endTime`**: Shift end time in `HH:MM` (24h format), or `""` for full-day holiday/sick/time-off entries.
- **`breakTime`**: Total break duration in `HH:MM` (e.g. `00:30` for 30 minutes), or `""` for full-day holiday/sick/time-off entries.
- **`breakTimerStart`**: Optional epoch milliseconds, present only while the break timer runs. Whole elapsed minutes are moved into `breakTime` and this anchor advances by the same amount.
- **`transferred`**: Boolean flag indicating whether the entry has been manually transferred into an external spreadsheet.

### 3.2. Settings Schema (`data/settings.json`)
```json
{
  "defaultStartTime": "08:30",
  "defaultEndTime": "17:00",
  "defaultBreakTime": "00:30",
  "dailyTargetTime": "08:00",
  "workingDays": [1, 2, 3, 4, 5],
  "initialOvertime": "+00:00",
  "themeAccent": "#3b82f6",
  "theme": "auto",
  "dateFormat": "de",
  "reminderEnabled": true,
  "reminderLeadMinutes": 15,
  "maxDailyEnabled": true,
  "maxDailyTime": "10:00",
  "breakCheckEnabled": true,
  "restCheckEnabled": true,
  "minRestTime": "11:00"
}
```

- **`initialOvertime`**: The **Starting balance** from prior tracking/Excel (also raised or lowered when deleted days keep their hours), formatted with sign and `HH:MM` (e.g. `"+14:30"` or `"-02:15"`). Editable directly in the Dashboard tab. The field accepts `HH:MM` or whole hours and rejects anything else.
- **`dailyTargetTime`**: Target daily working duration in `HH:MM` (default: `"08:00"`).
- **`workingDays`**: Weekday indices counted as working days, matching `Date.getDay()` (`0` = Sunday … `6` = Saturday; default `[1, 2, 3, 4, 5]` = Mon–Fri). Any day not listed has a target of `00:00`. An empty array is valid and makes every logged hour overtime.
- **`reminderLeadMinutes`**: Whole minutes before the end time to notify (number, not `HH:MM`). The Settings stepper edits it as `HH:MM` and converts on commit.
- **`dateFormat`**: How every date is shown: `"de"` (`Di, 29.12.2026`, default), `"en-GB"` (`Tue, 29/12/2026`), `"en-US"` (`Tue, 12/29/2026`) or `"iso"` (`Tue, 2026-12-29`). German keeps German weekdays; the others use English. Unknown values fall back to `"de"`.
- **`maxDailyEnabled` / `maxDailyTime`**, **`breakCheckEnabled`**, **`restCheckEnabled` / `minRestTime`**: the working time limit warnings (see §1).
- **`theme`**: `"auto"` (follow system), `"light"`, or `"dark"`. Applied as `data-theme` on `<html>`; `"auto"` removes the attribute so the CSS `prefers-color-scheme` block decides.

---

## 4. Guidelines for Developing & Modifying Apps

1. **Keep Core Fields in `HH:MM`**: Always maintain `startTime`, `endTime`, `breakTime`, and `dailyTargetTime` in standard `HH:MM` strings.
2. **Never Use `toISOString()` for Dates**: It converts to UTC, so after midnight in UTC+X the app would log the previous day. Use `store.localIso()`.
3. **Use `attachTimeField()` for Any Time Input**: Do not reintroduce `<input type="time">` — its 12h/24h rendering is decided by the device locale and it offers no 15 min stepping. Dates follow the same rule: show them with `ui.formatDate()`, which follows the **Date format** setting; a native `<input type="date">` may only sit invisibly over that text to supply the picker, since it formats by device locale.
4. **Autosave Today, Ask for Other Days**: Editors for *today* must call the `scheduleSave()` / `flushSave()` pair in `ui.js` rather than adding a Save button, and must not persist anything until the user actually interacts. Editors for any *other* day are manual: track a dirty flag, write only from an explicit Save, and confirm before discarding.
5. **Reminders Are Rescheduled, Never Accumulated**: `ui.syncReminder()` cancels and re-arms the single `REMINDER_ID` alarm. Call it after anything that could move today's end time; never schedule a second alarm.
6. **No `window.alert()` / `window.confirm()`**: Android's WebView titles them with the page's internal address. Ask with `ui.askConfirm(message, { confirmLabel, keep })`, which returns a Promise<boolean>; `keep` (`{ label, balance(checked) }`) adds the ticked keep-the-hours checkbox.
7. **Keep Status Messages Short**: Toasts are confirmations (`Saved`, `Target updated`), not sentences — never echo the full date back to the user.
8. **Isolate Logic in `store.js`**: DOM manipulation belongs in `ui.js`; math and JSON file reads/writes belong in `store.js`.
9. **No External Dependencies**: Keep everything vanilla HTML5, modern CSS, and ES Modules (`type="module"`).
10. **Update `manifest.json`**: Always add newly created files to the `"files"` array in `manifest.json`.
11. **Bump the Version on Every User-Facing Change**: `manifest.json` `"version"` follows semantic versioning. Bump the **minor** for a new feature (`1.2.0` → `1.3.0`), the **patch** for a fix or polish with no new feature (`1.3.0` → `1.3.1`), and the **major** only for a change that breaks existing saved data (`data/*.json` files the app can no longer read as before). Removing or reworking a rarely used option is not a major change. Docs-only or tooling-only changes don't bump. Release as a separate commit after the change is pushed: only `manifest.json`, message `Release X.Y.Z`.

### Chimera (standalone Android app)

`chimera.json` configures it; the builder is in the App² repository (`./chimera/chimera validate ../working-hours --platform android`). It ships `app2Update.seedDefaults` in place of the `data/` files, so keep them equal to the committed seeds. It requests exact-alarm access (`android.exactAlarms: "request"`) because reminders stay off without it. The APK is signed with this app’s own key (`WORKINGHOURS_RELEASE_*`; on GitHub, the `CHIMERA_GITHUB_*` secrets), and installed copies accept updates only from that key. Tagging `v<version>` on a commit of `main` builds and attaches it, with App² at the repository variable `APP2_STABLE_SHA`.

### Testing and user data

This repository contains the subapp at its root. Run `python3 dev_server.py` for a local browser preview; it writes real files under `data/`. Use a disposable copy for testing. Android notifications require App².

An installed App² subapp has its own private workspace. Repository edits do not automatically update it. Never overwrite an existing user's data, icon, settings, history or workspace to test this source. Use a separate disposable subapp for Android testing. Do not uninstall App² or clear its storage.
