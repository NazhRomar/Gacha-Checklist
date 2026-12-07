// Which checklists are due a reset. Each game resets its own Daily, Weekly
// and Monthly lists at its own hour (resetHourOf in lib/time.js), so a 6am
// game isn't cleared by the 4am reset. Pure - script.js does the clearing.

import { currentReset, resetHourOf } from "./time.js";

export const RESET_TYPES = ["d", "w", "m"];
const LEGACY_FIELDS = { d: "lastD", w: "lastW", m: "lastM" };

// The key a list's last reset is saved under in state.lastResets.
export function resetKey(gid, type) {
    return `${gid}-${type}`;
}

// [{ gid, type, at }] for every game list whose reset has passed since it was
// last reset, in game order and Daily -> Weekly -> Monthly within a game
// (the Genshin streak relies on the daily coming before the weekly).
// `at` is the boundary that passed.
//
// `state.lastResets` holds when each list was last reset. A list that isn't
// in it yet (a save from before games had their own reset hours) falls back
// to the old shared state.lastD / lastW / lastM.
export function dueResets(games, state, now = new Date()) {
    const last = state.lastResets || {};
    const out = [];
    for (const g of games) {
        const hour = resetHourOf(g);
        for (const type of RESET_TYPES) {
            const k = resetKey(g.id, type);
            const prev = Number.isFinite(last[k]) ? last[k] : (state[LEGACY_FIELDS[type]] || 0);
            const at = currentReset(type, now, hour);
            if (prev < at) out.push({ gid: g.id, type, at });
        }
    }
    return out;
}

// The old shared field for a reset type ("lastD" etc). Kept up to date for
// the 4am games so an older copy of the app that synced this state doesn't
// think the reset is still to come and clear everything again.
export function legacyResetField(type) {
    return LEGACY_FIELDS[type];
}
