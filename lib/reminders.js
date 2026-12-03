// Reminder settings and the schedule built from them. Pure functions - the
// app (on-device notifications) and the website (Web Push via the Worker)
// both turn the same settings into the same list of occurrences here.
//
// Two kinds of reminder:
//   reset  - one each for the daily/weekly/monthly reset. Fires at the reset
//            itself (4am) or at a set time on the reset day. Can't be deleted.
//   custom - any number (up to MAX_CUSTOM_REMINDERS): chosen weekdays, a set
//            time or a random time within a window, optionally only when the
//            day's dailies are still unfinished.

import {
    dateKey, addDays, mondayIndex, getReset, resetsFromCurrent, isValidHHMM,
    hhmmToMinutes, atMinutes, seededRandom, RESET_HOUR, minutesToHHMM, DAY_MS,
} from "./time.js";

export const CONFIG_VERSION = 2;
export const MAX_CUSTOM_REMINDERS = 10;
// Below this share of dailies done, an "only if unfinished" reminder fires.
// Keep in sync with NUDGE_THRESHOLD_PCT in sync-worker/worker.js.
export const NUDGE_THRESHOLD_PCT = 20;
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const RESET_CADENCES = ["d", "w", "m"];
export const RESET_NAMES = { d: "Daily reset", w: "Weekly reset", m: "Monthly reset" };
export const RESET_WHEN = { d: "Every day", w: "Mondays", m: "1st of the month" };
export const RESET_MESSAGES = {
    d: "Daily reset is here - commissions, resin, and dailies are ready.",
    w: "Weekly reset is here - trounce domains and weekly bosses are up.",
    m: "Monthly reset is here - monthly tasks are ready.",
};
export const NUDGE_MESSAGE = "You still have unfinished dailies today.";
export const CHECKIN_MESSAGE = "Time to check your dailies.";
export const TITLE = "Gacha Checklist";

const RESET_TIME_TEXT = minutesToHHMM(RESET_HOUR * 60);

export function resetReminder(cadence, enabled = true) {
    return { id: `reset-${cadence}`, kind: "reset", cadence, enabled, at: "reset" };
}

export function customReminder(id, overrides = {}) {
    return {
        id,
        kind: "custom",
        enabled: true,
        label: "",
        days: [...ALL_DAYS],
        mode: "fixed",
        time: "20:00",
        from: "12:00",
        to: "22:00",
        condition: "behind",
        ...overrides,
    };
}

export function newReminderId(existing) {
    let n = 1;
    const ids = new Set(existing.map(r => r.id));
    while (ids.has(`r${n}`)) n++;
    return `r${n}`;
}

export function defaultReminders() {
    return [
        ...RESET_CADENCES.map(c => resetReminder(c, true)),
        // Examples to switch on, matching the old default check-in times.
        customReminder("r1", { time: "17:00", enabled: false }),
        customReminder("r2", { time: "20:00", enabled: false }),
    ];
}

// Turns any stored config into the current shape. v1 had
// `prefs: {daily, weekly, monthly, nudges}` + `checkpoints: ["17:00", ...]`.
export function migratePushCfg(cfg) {
    const base = cfg && typeof cfg === "object" ? cfg : {};
    const keep = {};
    if (base.subscribed) keep.subscribed = true;
    if (base.deviceId) keep.deviceId = base.deviceId;

    if (base.version === CONFIG_VERSION && Array.isArray(base.reminders)) {
        // Make sure all three reset reminders exist, in order, then the custom ones.
        const resets = RESET_CADENCES.map(c =>
            base.reminders.find(r => r.kind === "reset" && r.cadence === c) || resetReminder(c, true));
        const custom = base.reminders.filter(r => r.kind === "custom").map(r => customReminder(r.id, r));
        return { ...base, version: CONFIG_VERSION, reminders: [...resets, ...custom] };
    }

    if (!base.prefs && !base.checkpoints) {
        return { ...keep, version: CONFIG_VERSION, reminders: defaultReminders() };
    }

    const prefs = base.prefs || {};
    const names = { d: "daily", w: "weekly", m: "monthly" };
    const resets = RESET_CADENCES.map(c => resetReminder(c, !!prefs[names[c]]));
    const custom = (base.checkpoints || [])
        .filter(isValidHHMM)
        .map((t, i) => customReminder(`r${i + 1}`, { time: t, enabled: !!prefs.nudges, condition: "behind" }));
    return { ...keep, version: CONFIG_VERSION, reminders: [...resets, ...custom] };
}

// Why a reminder can't be saved as-is, or null if it's fine.
export function validateReminder(r) {
    if (r.kind === "reset") {
        return r.at === "reset" || isValidHHMM(r.at) ? null : "Pick a time.";
    }
    if (!Array.isArray(r.days) || r.days.length === 0) return "Pick at least one day.";
    if (r.mode === "random") {
        if (!isValidHHMM(r.from) || !isValidHHMM(r.to)) return "Pick a start and end time.";
        if (hhmmToMinutes(r.from) >= hhmmToMinutes(r.to)) return "The window has to end after it starts.";
        return null;
    }
    return isValidHHMM(r.time) ? null : "Pick a time.";
}

function describeDays(days) {
    const set = [...new Set(days)].sort((a, b) => a - b);
    if (set.length === 7) return "Every day";
    if (set.join() === "0,1,2,3,4") return "Weekdays";
    if (set.join() === "5,6") return "Weekends";
    return set.map(d => DAY_NAMES[d]).join(", ");
}

function timeText(r) {
    return r.mode === "random" ? `Random ${r.from}–${r.to}` : r.time;
}

// The title + subtitle a settings row shows for a reminder.
export function describeReminder(r) {
    if (r.kind === "reset") {
        const when = r.at === "reset" ? `at reset (${RESET_TIME_TEXT})` : r.at;
        return { title: RESET_NAMES[r.cadence], subtitle: `${RESET_WHEN[r.cadence]} · ${when}` };
    }
    const label = (r.label || "").trim();
    const title = label || (r.mode === "random" ? `Random check-in · ${r.from}–${r.to}` : `Check-in · ${r.time}`);
    const parts = [describeDays(r.days)];
    if (label) parts.push(timeText(r));
    if (r.condition === "behind") parts.push("only if dailies unfinished");
    return { title, subtitle: parts.join(" · ") };
}

// Every upcoming notification for the next `days` days, soonest first:
//   [{ key, at, title, body, onlyIfBehind }]
// `key` ("<reminderId>@<YYYY-MM-DD>") is stable per occurrence, so the
// Worker can remember what it already sent across schedule refreshes.
//
// evaluateCondition = true (the app): "only if unfinished" reminders that
// fall in the current game day are dropped once progress is at or above the
// threshold; later days are kept, since progress resets to 0 by then.
// evaluateCondition = false (the Worker): they're all kept and flagged
// onlyIfBehind, and the Worker checks progress when it's time to send.
export function buildOccurrences(cfg, { now = new Date(), days = 30, progressPct = 0, evaluateCondition = true } = {}) {
    const reminders = (cfg && cfg.reminders) || [];
    const nowMs = now.getTime();
    const end = nowMs + days * DAY_MS;
    const out = [];
    const keep = (o) => { if (o.at > nowMs && o.at <= end) out.push(o); };

    for (const r of reminders) {
        if (!r.enabled || validateReminder(r)) continue;

        if (r.kind === "reset") {
            // Start from the reset currently in effect, so "09:00 on the reset
            // day" still fires today if today's 4am reset already happened.
            const count = r.cadence === "d" ? days + 2 : r.cadence === "w" ? Math.ceil(days / 7) + 2 : Math.ceil(days / 28) + 2;
            for (const resetAt of resetsFromCurrent(r.cadence, count, now)) {
                let at = resetAt;
                if (r.at !== "reset") {
                    at = atMinutes(resetAt, hhmmToMinutes(r.at));
                    // A time before 4am belongs to the night after the reset.
                    if (at < resetAt) at = atMinutes(addDays(resetAt, 1), hhmmToMinutes(r.at));
                }
                keep({ key: `${r.id}@${dateKey(resetAt)}`, at, title: TITLE, body: RESET_MESSAGES[r.cadence], onlyIfBehind: false });
            }
            continue;
        }

        const behind = r.condition === "behind";
        const label = (r.label || "").trim();
        const body = label || (behind ? NUDGE_MESSAGE : CHECKIN_MESSAGE);
        const gameDayEnds = getReset("d", now);
        const underThreshold = progressPct < NUDGE_THRESHOLD_PCT;

        for (let offset = 0; offset <= days; offset++) {
            const day = addDays(now, offset);
            if (!r.days.includes(mondayIndex(day))) continue;
            const key = `${r.id}@${dateKey(day)}`;
            let minute;
            if (r.mode === "random") {
                const from = hhmmToMinutes(r.from), to = hhmmToMinutes(r.to);
                minute = from + Math.floor(seededRandom(key) * (to - from));
            } else {
                minute = hhmmToMinutes(r.time);
            }
            const at = atMinutes(day, minute);
            if (behind && evaluateCondition && at < gameDayEnds && !underThreshold) continue;
            keep({ key, at, title: TITLE, body, onlyIfBehind: behind && !evaluateCondition });
        }
    }

    return out.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
