// Date/time helpers shared by the app, the reminder scheduler and the tests.
// Pure functions only - no DOM, no storage - so Node can test them directly.

// Games reset at 4am local time unless data.js gives them a `resetHour`
// (Petit Planet resets at 6am).
export const RESET_HOUR = 4;

export function resetHourOf(game) {
    const h = game && game.resetHour;
    return Number.isInteger(h) && h >= 0 && h <= 23 ? h : RESET_HOUR;
}

const DAY_MS = 86400000;

// The next daily ("d"), weekly ("w", Monday) or monthly ("m", the 1st) reset
// boundary strictly after `now`, at `hour` (4am unless given).
export function getReset(type, now = new Date(), hour = RESET_HOUR) {
    const r = new Date(now);
    r.setHours(hour, 0, 0, 0);
    if (type === "d") {
        if (now >= r) r.setDate(r.getDate() + 1);
    } else if (type === "w") {
        const d = r.getDay(), diff = (1 - d + 7) % 7;
        r.setDate(r.getDate() + (diff === 0 && now >= r ? 7 : diff));
    } else {
        r.setDate(1);
        if (now >= r) r.setMonth(r.getMonth() + 1);
    }
    return r.getTime();
}

// Moves a reset boundary one period forward (n = 1) or back (n = -1).
// Steps with setDate/setMonth rather than fixed milliseconds, so a DST
// change keeps it on the same hour.
export function stepReset(type, ms, n) {
    const d = new Date(ms);
    if (type === "d") d.setDate(d.getDate() + n);
    else if (type === "w") d.setDate(d.getDate() + 7 * n);
    else d.setMonth(d.getMonth() + n);
    return d.getTime();
}

// The `count` reset boundaries starting with the one currently in effect
// (the most recent one at or before `now`), oldest first.
export function resetsFromCurrent(type, count, now = new Date(), hour = RESET_HOUR) {
    let at = stepReset(type, getReset(type, now, hour), -1);
    const out = [];
    for (let i = 0; i < count; i++) {
        out.push(at);
        at = stepReset(type, at, 1);
    }
    return out;
}

// Genshin's Spiral Abyss gets a new season once a month, on the 16th at 4am
// (since 4.7; before that it also reset on the 1st). Returns the start of
// the season in effect at `now`.
export const ABYSS_RESET_DAY = 16;
export function abyssSeasonStart(now = new Date()) {
    const d = new Date(now.getFullYear(), now.getMonth(), ABYSS_RESET_DAY, RESET_HOUR, 0, 0, 0);
    if (d.getTime() > now.getTime()) d.setMonth(d.getMonth() - 1);
    return d.getTime();
}

// The reset currently in effect (the most recent one at or before `now`).
export function currentReset(type, now = new Date(), hour = RESET_HOUR) {
    return stepReset(type, getReset(type, now, hour), -1);
}

// Between midnight and 4am the calendar date has moved on but the game day
// hasn't reset yet - so "today" for streak purposes uses the 4am boundary.
export function gameDay(date = new Date(), hour = RESET_HOUR) {
    const d = new Date(date);
    if (d.getHours() < hour) d.setDate(d.getDate() - 1);
    return d;
}

// Monday = 0 ... Sunday = 6, matching DAY_LABELS in script.js.
export function mondayIndex(date) {
    return (date.getDay() + 6) % 7;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidHHMM(s) {
    return typeof s === "string" && HHMM_RE.test(s);
}

export function hhmmToMinutes(s) {
    const [h, m] = s.split(":").map(Number);
    return h * 60 + m;
}

export function minutesToHHMM(min) {
    const h = Math.floor(min / 60), m = min % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// That calendar date at minute-of-day `min`, local time.
export function atMinutes(date, min) {
    const d = new Date(date);
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    return d.getTime();
}

// Local calendar date as YYYY-MM-DD (not toISOString, which is UTC).
export function dateKey(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(date, n) {
    const d = new Date(date);
    d.setDate(d.getDate() + n);
    return d;
}

// A number in [0, 1) that's always the same for the same string - used so a
// "random time" reminder keeps the same time across the many reschedules in
// a day, but gets a different one each day. FNV-1a hash + a mulberry32 step.
export function seededRandom(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    let t = (h + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export { DAY_MS };
