// Reminder settings and the schedule built from them. Pure functions - the
// app (on-device notifications) and the website (Web Push via the Worker)
// both turn the same settings into the same list of occurrences here, and
// lib/notify-text.js turns each occurrence into its notification text.
//
// Three kinds of reminder, each covering the games you pick:
//   reset    - one each for the daily/weekly/monthly reset. Fires at each
//              game's reset (4am, or 6am for Petit Planet) or at a set time
//              on the reset day. Can't be deleted.
//   deadline - "week ending" (the day before the weekly reset), "month
//              ending" (the last day of the month) and "challenge ending"
//              (the day before a Challenge tab season ends), each only if
//              something's left. Can't be deleted; off by default.
//   custom   - up to MAX_CUSTOM_REMINDERS: chosen weekdays, at a set time,
//              a random time in a window, or some hours before reset; for
//              dailies, weeklies or monthlies; always, only if any game has
//              some left, or only while under a chosen share done.
//
// Every reminder has `skipGames`, the games it leaves out (so a game added
// later is included automatically), and the config has `offGames`, games
// left out of every reminder.

import {
    dateKey, addDays, mondayIndex, resetsFromCurrent, isValidHHMM,
    hhmmToMinutes, atMinutes, seededRandom, minutesToHHMM, resetHourOf, DAY_MS,
} from "./time.js";
import { listWords, TITLE } from "./notify-text.js";

export { TITLE };
export const CONFIG_VERSION = 3;
export const MAX_CUSTOM_REMINDERS = 10;
export const MAX_HOURS_BEFORE = 12;
// The default for "only if under X% done", and what older "only if dailies
// unfinished" reminders become. Keep in sync with NUDGE_THRESHOLD_PCT in
// sync-worker/worker.js (still used for reminders from older sites).
export const NUDGE_THRESHOLD_PCT = 20;
export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const RESET_CADENCES = ["d", "w", "m"];
export const DEADLINE_CADENCES = ["w", "m", "a"];
export const LISTS = ["d", "w", "m"];
export const MODES = ["fixed", "random", "before"];
export const CONDITIONS = ["always", "any", "under"];
const LIST_KEYS = { d: "daily", w: "weekly", m: "monthly" };

export const RESET_NAMES = { d: "Daily reset", w: "Weekly reset", m: "Monthly reset" };
export const RESET_WHEN = { d: "Every day", w: "Mondays", m: "1st of the month" };
export const DEADLINE_NAMES = { w: "Week ending", m: "Month ending", a: "Challenge ending" };
export const DEADLINE_WHEN = {
    w: "Day before the weekly reset",
    m: "Last day of the month",
    a: "Day before a challenge ends",
};

export function resetReminder(cadence, enabled = true) {
    return { id: `reset-${cadence}`, kind: "reset", cadence, enabled, at: "reset", skipGames: [] };
}

export function deadlineReminder(cadence, enabled = false) {
    return { id: `deadline-${cadence}`, kind: "deadline", cadence, enabled, time: "20:00", skipGames: [] };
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
        before: 2,
        list: "d",
        condition: "any",
        pct: NUDGE_THRESHOLD_PCT,
        skipGames: [],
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
        ...DEADLINE_CADENCES.map(c => deadlineReminder(c, false)),
        // Examples to switch on, matching the old default check-in times.
        customReminder("r1", { time: "17:00", enabled: false }),
        customReminder("r2", { time: "20:00", enabled: false }),
    ];
}

const strings = (a) => (Array.isArray(a) ? a.filter(x => typeof x === "string") : []);

// Puts the built-in reminders first (all of them, in order), then the
// custom ones, each with every current field.
function arrange(reminders) {
    const resets = RESET_CADENCES.map(c => {
        const r = reminders.find(x => x.kind === "reset" && x.cadence === c);
        return r ? { ...resetReminder(c, !!r.enabled), at: r.at, skipGames: strings(r.skipGames) } : resetReminder(c, true);
    });
    const deadlines = DEADLINE_CADENCES.map(c => {
        const r = reminders.find(x => x.kind === "deadline" && x.cadence === c);
        return r ? { ...deadlineReminder(c, !!r.enabled), time: r.time, skipGames: strings(r.skipGames) } : deadlineReminder(c, false);
    });
    const custom = reminders.filter(r => r.kind === "custom").map(r => {
        const c = customReminder(r.id, r);
        c.skipGames = strings(c.skipGames);
        return c;
    });
    return [...resets, ...deadlines, ...custom];
}

// v2's "only if dailies unfinished" was "under 20% of all dailies done".
function fromV2Custom(r) {
    const { condition, ...rest } = r;
    return condition === "behind"
        ? { ...rest, list: "d", condition: "under", pct: NUDGE_THRESHOLD_PCT }
        : { ...rest, list: "d", condition: "always" };
}

// Turns any stored config into the current shape.
//   v1: `prefs: {daily, weekly, monthly, nudges}` + `checkpoints: ["17:00", ...]`.
//   v2: `reminders` with reset + custom only, condition "always" | "behind".
export function migratePushCfg(cfg) {
    const base = cfg && typeof cfg === "object" ? cfg : {};
    const keep = {};
    if (base.subscribed) keep.subscribed = true;
    if (base.deviceId) keep.deviceId = base.deviceId;
    const offGames = strings(base.offGames);

    if (base.version === CONFIG_VERSION && Array.isArray(base.reminders)) {
        return { ...base, version: CONFIG_VERSION, offGames, reminders: arrange(base.reminders) };
    }

    if (base.version === 2 && Array.isArray(base.reminders)) {
        const reminders = base.reminders.map(r => (r.kind === "custom" ? fromV2Custom(r) : r));
        return { ...base, version: CONFIG_VERSION, offGames, reminders: arrange(reminders) };
    }

    if (!base.prefs && !base.checkpoints) {
        return { ...keep, version: CONFIG_VERSION, offGames, reminders: defaultReminders() };
    }

    const prefs = base.prefs || {};
    const names = { d: "daily", w: "weekly", m: "monthly" };
    const resets = RESET_CADENCES.map(c => resetReminder(c, !!prefs[names[c]]));
    const custom = (base.checkpoints || [])
        .filter(isValidHHMM)
        .map((t, i) => fromV2Custom(customReminder(`r${i + 1}`, { time: t, enabled: !!prefs.nudges, condition: "behind" })));
    return { ...keep, version: CONFIG_VERSION, offGames, reminders: arrange([...resets, ...custom]) };
}

// The games a reminder can cover: for a reset or deadline reminder, the
// games with tasks of that cadence; for a custom one, of its list. The
// Challenge-ending reminder covers whatever games have a Challenge tab, so
// the caller passes those in.
export function reminderList(r) {
    if (r.kind === "custom") return r.list;
    if (r.kind === "deadline" && r.cadence === "a") return null;
    return r.cadence;
}

export function gameHasList(g, list) {
    return Array.isArray(g[LIST_KEYS[list]]) && g[LIST_KEYS[list]].length > 0;
}

// Why a reminder can't be saved as-is, or null if it's fine. `eligible` is
// the ids of the games it could cover (when given, at least one of them
// must be left in).
export function validateReminder(r, eligible = null) {
    if (eligible && eligible.length && eligible.every(id => (r.skipGames || []).includes(id))) {
        return "Pick at least one game.";
    }
    if (r.kind === "reset") {
        return r.at === "reset" || isValidHHMM(r.at) ? null : "Pick a time.";
    }
    if (r.kind === "deadline") {
        return isValidHHMM(r.time) ? null : "Pick a time.";
    }
    if (!LISTS.includes(r.list)) return "Pick dailies, weeklies or monthlies.";
    if (!CONDITIONS.includes(r.condition)) return "Pick when to send it.";
    if (r.condition === "under" && !(Number.isInteger(r.pct) && r.pct >= 1 && r.pct <= 99)) {
        return "Pick a percentage from 1 to 99.";
    }
    if (!MODES.includes(r.mode)) return "Pick a time.";
    if (usesDays(r) && (!Array.isArray(r.days) || r.days.length === 0)) return "Pick at least one day.";
    if (r.mode === "before") {
        return Number.isInteger(r.before) && r.before >= 1 && r.before <= MAX_HOURS_BEFORE
            ? null : `Pick 1 to ${MAX_HOURS_BEFORE} hours.`;
    }
    if (r.mode === "random") {
        if (!isValidHHMM(r.from) || !isValidHHMM(r.to)) return "Pick a start and end time.";
        if (hhmmToMinutes(r.from) >= hhmmToMinutes(r.to)) return "The window has to end after it starts.";
        return null;
    }
    return isValidHHMM(r.time) ? null : "Pick a time.";
}

// "N hours before reset" for weeklies or monthlies fires once a week or
// month, so its weekday chips don't apply.
export function usesDays(r) {
    return r.kind === "custom" && !(r.mode === "before" && r.list !== "d");
}

function describeDays(days) {
    const set = [...new Set(days)].sort((a, b) => a - b);
    if (set.length === 7) return "Every day";
    if (set.join() === "0,1,2,3,4") return "Weekdays";
    if (set.join() === "5,6") return "Weekends";
    return set.map(d => DAY_NAMES[d]).join(", ");
}

function hoursText(n) {
    return `${n} hour${n === 1 ? "" : "s"}`;
}

function timeText(r) {
    if (r.mode === "random") return `Random ${r.from}–${r.to}`;
    if (r.mode === "before") return `${hoursText(r.before)} before reset`;
    return r.time;
}

// Which games a reminder covers, as a short "GI, HSR" - only when it leaves
// out some it could cover. `games` is [{ id, badge }] of those it could.
function gamesText(r, games) {
    const skip = r.skipGames || [];
    if (!games || !games.some(g => skip.includes(g.id))) return "";
    return games.filter(g => !skip.includes(g.id)).map(g => g.badge).join(", ");
}

// The title + subtitle a settings row shows for a reminder.
export function describeReminder(r, games = null) {
    const parts = [];
    let title;
    if (r.kind === "reset") {
        title = RESET_NAMES[r.cadence];
        parts.push(RESET_WHEN[r.cadence], r.at === "reset" ? "at reset" : r.at);
    } else if (r.kind === "deadline") {
        title = DEADLINE_NAMES[r.cadence];
        parts.push(DEADLINE_WHEN[r.cadence], r.time);
    } else {
        const label = (r.label || "").trim();
        const w = listWords(r.list);
        title = label || (r.mode === "random" ? `Random check-in · ${r.from}–${r.to}`
            : r.mode === "before" ? `${hoursText(r.before)} before reset`
            : `Check-in · ${r.time}`);
        if (usesDays(r)) parts.push(describeDays(r.days));
        if (label) parts.push(timeText(r));
        if (r.list !== "d") parts.push(w.lower);
        if (r.condition === "any") parts.push(`only if ${w.lower} unfinished`);
        if (r.condition === "under") parts.push(`only if under ${r.pct}% done`);
    }
    const g = gamesText(r, games);
    if (g) parts.push(g);
    return { title, subtitle: parts.join(" · ") };
}

// What an older Worker (from before reminders named the games) shows, and
// whether it should check progress first. A Worker from this version reads
// `check` instead.
function fallback(check) {
    if (check.kind === "reset") return { body: `${listWords(check.list).reset} is here.`, onlyIfBehind: false };
    if (check.kind === "check") {
        const label = String(check.label || "").trim();
        return { body: label || "Time to check your checklist.", onlyIfBehind: check.cond !== "always" };
    }
    return { body: "Something's ending soon on your checklist.", onlyIfBehind: false };
}

// Every upcoming notification for the next `days` days, soonest first:
//   [{ key, at, check, title, body, onlyIfBehind }]
// `check` says what to show (lib/notify-text.js resolves it into the
// actual text, or skips it); title/body/onlyIfBehind are only for older
// Workers. `key` ("<reminderId>@<date>...") is stable per occurrence, so the
// Worker can remember what it already sent across schedule refreshes.
//
// `games` are the game objects reminders may cover (the caller leaves out
// games hidden on the checklist). `challenges` are the Challenge tab seasons
// still to end: [{ gid, id, name, endTime }].
export function buildOccurrences(cfg, { now = new Date(), days = 30, games = [], challenges = [] } = {}) {
    const reminders = (cfg && cfg.reminders) || [];
    const off = strings(cfg && cfg.offGames);
    const nowMs = now.getTime();
    const end = nowMs + days * DAY_MS;
    const out = [];
    const keep = (key, at, check) => {
        if (at > nowMs && at <= end) out.push({ key, at, check, title: TITLE, ...fallback(check) });
    };
    // Several games firing at the same moment become one notification.
    const grouped = () => {
        const byAt = new Map();
        return {
            add(at, gid, day) {
                if (!byAt.has(at)) byAt.set(at, { day, games: [] });
                byAt.get(at).games.push(gid);
            },
            each(cb) {
                for (const [at, { day, games: gids }] of byAt) cb(at, gids, day);
            },
        };
    };
    const clock = (at) => minutesToHHMM(new Date(at).getHours() * 60 + new Date(at).getMinutes());

    for (const r of reminders) {
        if (!r.enabled || validateReminder(r)) continue;
        const skip = [...off, ...strings(r.skipGames)];
        const list = reminderList(r);
        const covered = games.filter(g => !skip.includes(g.id) && (list === null || gameHasList(g, list)));

        if (r.kind === "reset") {
            const count = r.cadence === "d" ? days + 2 : r.cadence === "w" ? Math.ceil(days / 7) + 2 : Math.ceil(days / 28) + 2;
            const groups = grouped();
            for (const g of covered) {
                for (const resetAt of resetsFromCurrent(r.cadence, count, now, resetHourOf(g))) {
                    let at = resetAt;
                    if (r.at !== "reset") {
                        // On the reset day; a time before the reset means the night after.
                        at = atMinutes(resetAt, hhmmToMinutes(r.at));
                        if (at < resetAt) at = atMinutes(addDays(resetAt, 1), hhmmToMinutes(r.at));
                    }
                    groups.add(at, g.id);
                }
            }
            groups.each((at, gids) => keep(`${r.id}@${dateKey(at)}T${clock(at)}`, at, { kind: "reset", list: r.cadence, games: gids }));
            continue;
        }

        if (r.kind === "deadline") {
            const minute = hhmmToMinutes(r.time);
            if (r.cadence === "a") {
                for (const c of challenges) {
                    if (skip.includes(c.gid) || !games.some(g => g.id === c.gid)) continue;
                    const at = atMinutes(addDays(c.endTime, -1), minute);
                    if (at >= c.endTime) continue;
                    keep(`${r.id}@${dateKey(at)}~${c.id}`, at, { kind: "challenge", gid: c.gid, id: c.id, name: c.name });
                }
                continue;
            }
            const count = r.cadence === "w" ? Math.ceil(days / 7) + 2 : Math.ceil(days / 28) + 2;
            const groups = grouped();
            for (const g of covered) {
                for (const resetAt of resetsFromCurrent(r.cadence, count, now, resetHourOf(g))) {
                    groups.add(atMinutes(addDays(resetAt, -1), minute), g.id);
                }
            }
            groups.each((at, gids) => keep(`${r.id}@${dateKey(at)}`, at, { kind: "deadline", list: r.cadence, games: gids }));
            continue;
        }

        // custom
        if (!covered.length) continue;
        const check = (gids) => ({
            kind: "check", list: r.list, games: gids, cond: r.condition, pct: r.pct, label: (r.label || "").trim(),
        });

        if (r.mode === "before") {
            const count = r.list === "d" ? days + 2 : r.list === "w" ? Math.ceil(days / 7) + 2 : Math.ceil(days / 28) + 2;
            const groups = grouped();
            for (const g of covered) {
                for (const resetAt of resetsFromCurrent(r.list, count, now, resetHourOf(g))) {
                    // For dailies, the weekday chips pick the game day that's ending.
                    if (r.list === "d" && !r.days.includes(mondayIndex(addDays(resetAt, -1)))) continue;
                    groups.add(resetAt - r.before * 3600000, g.id);
                }
            }
            groups.each((at, gids) => keep(`${r.id}@${dateKey(at)}T${clock(at)}`, at, check(gids)));
            continue;
        }

        const gids = covered.map(g => g.id);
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
            keep(key, atMinutes(day, minute), check(gids));
        }
    }

    return out.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
}
