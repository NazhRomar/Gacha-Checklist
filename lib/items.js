// Checklist item helpers: which tasks exist, which are hidden, progress
// counts. Pure functions over (games, state) - no DOM - so Node can test them.
//
// Task ids are `${gameId}-${type}-${index}`, with type d/w/m/a. A hidden
// task's id is in `state.hidden`; a hidden game's own id ("gi") is too.

import { getReset, resetHourOf } from "./time.js";

export const TASK_LIST_TYPES = [["daily", "d"], ["weekly", "w"], ["monthly", "m"], ["abyss", "a"]];
export const TYPE_KEYS = Object.fromEntries(TASK_LIST_TYPES.map(([key, type]) => [type, key]));

export function taskLabel(t) {
    return typeof t === "string" ? t : t.label;
}

export function taskId(gid, type, i) {
    return `${gid}-${type}-${i}`;
}

// cb(game, type, index, task) for every task in every list.
export function forEachTask(games, cb) {
    games.forEach(g => {
        TASK_LIST_TYPES.forEach(([key, type]) => {
            (g[key] || []).forEach((t, i) => cb(g, type, i, t));
        });
    });
}

export function forEachOptionalTask(games, cb) {
    forEachTask(games, (g, type, i, t) => {
        if (typeof t === "object" && t.optional) cb(g, type, i, t);
    });
}

// Optional items are opt-in: a fresh install starts with them hidden.
export function defaultHiddenIds(games) {
    const ids = [];
    forEachOptionalTask(games, (g, type, i) => ids.push(taskId(g.id, type, i)));
    return ids;
}

// Every task id in one of a game's lists.
export function listIds(game, type) {
    return (game[TYPE_KEYS[type]] || []).map((_, i) => taskId(game.id, type, i));
}

// Done/total for the progress bar and sidebar pill. Challenge tasks aren't
// counted (they're not on a daily/weekly cadence), and Monthly only when shown.
export function taskCounts(game, state) {
    let done = 0, total = 0;
    const types = ["d", "w", ...(state.hideMonthly ? [] : ["m"])];
    types.forEach(type => {
        listIds(game, type).forEach(id => {
            if (state.hidden.includes(id)) return;
            total++;
            if (state.checked[id]) done++;
        });
    });
    return { done, total };
}

// Share of visible daily tasks done across all *shown* games - what the
// "only if dailies unfinished" reminders check against.
export function dailyProgressPct(games, state) {
    let done = 0, total = 0;
    games.forEach(g => {
        if (state.hidden.includes(g.id)) return;
        listIds(g, "d").forEach(id => {
            if (state.hidden.includes(id)) return;
            total++;
            if (state.checked[id]) done++;
        });
    });
    return total === 0 ? 100 : Math.round((done / total) * 100);
}

// What reminders check against (see lib/notify-text.js): for each shown game,
// done/total of its visible Daily, Weekly and Monthly tasks, and `until`,
// that list's next reset - after which it counts as nothing done. A game
// with no tasks in a list is left out of that list.
export function progressByGame(games, state, now = new Date()) {
    const out = {};
    games.forEach(g => {
        if (state.hidden.includes(g.id)) return;
        const hour = resetHourOf(g);
        const lists = {};
        ["d", "w", "m"].forEach(type => {
            let done = 0, total = 0;
            listIds(g, type).forEach(id => {
                if (state.hidden.includes(id)) return;
                total++;
                if (state.checked[id]) done++;
            });
            if (total) lists[type] = { done, total, until: getReset(type, now, hour) };
        });
        out[g.id] = lists;
    });
    return out;
}

// The functions below return a NEW hidden array and leave the input alone.

export function toggleHidden(hidden, id) {
    return hidden.includes(id) ? hidden.filter(h => h !== id) : [...hidden, id];
}

export function setListVisible(hidden, game, type, visible) {
    const ids = listIds(game, type);
    const rest = hidden.filter(h => !ids.includes(h));
    return visible ? rest : [...rest, ...ids];
}

// Restores one game's tasks to the defaults (optional ones hidden, the rest
// shown). Leaves other games and the game's own shown/hidden flag alone.
export function resetGameItems(hidden, game) {
    const gameTaskIds = TASK_LIST_TYPES.flatMap(([, type]) => listIds(game, type));
    const defaults = defaultHiddenIds([game]);
    return [...hidden.filter(h => !gameTaskIds.includes(h)), ...defaults];
}
