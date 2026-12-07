// The task lists in data.js can change without a new app build: the
// Android app fetches data.js from the website, keeps the last good copy,
// and falls back to the copy built into the APK. This file holds the pure
// part (where to fetch it, and whether a fetched copy is safe to use), so
// Node can test it. The fetching itself is in script.js ("Task list").
// data.js is loaded from a blob URL there, so it must not import anything.
//
// Saved checkmarks and hidden items are keyed by each task's position in its
// list, so new tasks go at the END of a list. Renaming one in place is fine.

export const REMOTE_DATA_URL = "https://nazhromar.github.io/Gacha-Checklist/data.js";

// The data.js layout this app understands. If data.js ever needs something
// the app's code doesn't handle yet (a new kind of task, a new game), bump
// DATA_FORMAT in data.js and here together: older apps then ignore the new
// list and keep the one they have until they're updated.
export const SUPPORTED_DATA_FORMAT = 2;

const LIST_KEYS = ["daily", "weekly", "monthly", "abyss"];

// Tasks script.js finds by name (Commissions/Resin drive the weekly streak,
// the challenge resets and ZZZ's Login mirroring). A list without them would
// break the app, so it's refused.
const REQUIRED_LABELS = {
    gi: { daily: ["Commissions", "Resin"], abyss: ["Spiral Abyss", "Imaginarium Theater"] },
    zzz: { daily: ["Login", "Errands"] },
};

function taskProblem(t) {
    if (typeof t === "string") return t.trim() ? null : "an empty task name";
    if (!t || typeof t !== "object") return "a task that isn't text or an object";
    if (typeof t.label !== "string" || !t.label.trim()) return "a task without a label";
    if (t.optional !== undefined && typeof t.optional !== "boolean") return `"${t.label}" has a non-true/false optional`;
    if (t.min !== undefined && !Number.isInteger(t.min)) return `"${t.label}" has a non-whole-number min`;
    if (t.sub !== undefined && !(Array.isArray(t.sub) && t.sub.every(s => typeof s === "string" && s.trim()))) {
        return `"${t.label}" has a sub-list that isn't all text`;
    }
    return null;
}

// Returns why a data.js module can't be used, or null if it's fine.
// `bundled` is the app's own list: a fetched one must cover exactly the same
// games, since each game's colours and icon ship with the app.
export function gameDataProblem(mod, bundled) {
    if (!mod || typeof mod !== "object") return "not a module";
    if (typeof mod.DATA_FORMAT !== "number") return "no DATA_FORMAT";
    if (mod.DATA_FORMAT > SUPPORTED_DATA_FORMAT) return `format ${mod.DATA_FORMAT} needs a newer app`;
    const games = mod.games;
    if (!Array.isArray(games)) return "no games list";

    const ids = games.map(g => g && g.id);
    const want = bundled.map(g => g.id);
    if (ids.length !== want.length || !want.every(id => ids.includes(id))) {
        return `games are ${ids.join(", ")}, expected ${want.join(", ")}`;
    }

    for (const g of games) {
        if (typeof g.name !== "string" || !g.name.trim()) return `${g.id} has no name`;
        if (g.resetHour !== undefined && !(Number.isInteger(g.resetHour) && g.resetHour >= 0 && g.resetHour <= 23)) {
            return `${g.id} has a resetHour that isn't a whole hour from 0 to 23`;
        }
        for (const key of LIST_KEYS) {
            if (g[key] === undefined) continue;
            if (!Array.isArray(g[key])) return `${g.id}.${key} isn't a list`;
            for (const t of g[key]) {
                const p = taskProblem(t);
                if (p) return `${g.id}.${key} has ${p}`;
            }
        }
        for (const [key, labels] of Object.entries(REQUIRED_LABELS[g.id] || {})) {
            const have = (g[key] || []).map(t => (typeof t === "string" ? t : t.label));
            const missing = labels.find(l => !have.includes(l));
            if (missing) return `${g.id}.${key} is missing "${missing}"`;
        }
    }

    const errands = games.find(g => g.id === "zzz").daily.find(t => typeof t === "object" && t.label === "Errands");
    if (!errands.sub || !errands.sub.includes("Login")) return `zzz Errands is missing its "Login" sub-task`;
    return null;
}

// Same task lists? Compares content, not the file text, so editing a comment
// in data.js doesn't count as a change.
export function sameGameData(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}
