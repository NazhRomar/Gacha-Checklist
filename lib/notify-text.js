// Turns a reminder's "check" into the notification it should show, or null
// when it should be skipped (e.g. "only if unfinished" and everything's done).
// Shared by the app (on-device notifications, resolved when they're
// scheduled) and the Worker (Web Push, resolved when they're sent), so both
// say the same thing. Pure, and imports nothing: the Worker bundles it.
//
// A check is one of:
//   { kind: "reset",     list, games }                    - a list just reset
//   { kind: "check",     list, games, cond, pct, label }  - a check-in
//   { kind: "deadline",  list, games }                    - week/month ends tomorrow
//   { kind: "challenge", gid, id, name }                  - a challenge ends tomorrow
// `list` is "d" | "w" | "m"; `games` is a list of game ids.
//
// `ctx` is { progress, names }:
//   progress - { games: { [gid]: { d|w|m: { done, total, until } } },
//                challenges: { [checkId]: until | null } }
//              `until` is when that progress stops counting (the list's next
//              reset): from then on the list counts as nothing done.
//   names    - { [gid]: { name, badge } }

export const TITLE = "Gacha Checklist";

const WORDS = {
    d: { lower: "dailies", upper: "Dailies", reset: "Daily reset" },
    w: { lower: "weeklies", upper: "Weeklies", reset: "Weekly reset" },
    m: { lower: "monthlies", upper: "Monthlies", reset: "Monthly reset" },
};

export function listWords(list) {
    return WORDS[list] || WORDS.d;
}

// { done, total, left } for one game's list at time `at`, or null when the
// game has nothing in that list (or nothing is known about it).
export function listProgress(progress, gid, list, at) {
    const p = progress && progress.games && progress.games[gid] && progress.games[gid][list];
    if (!p || !p.total) return null;
    const done = Number.isFinite(p.until) && at >= p.until ? 0 : Math.min(p.done || 0, p.total);
    return { done, total: p.total, left: p.total - done };
}

// "A", "A and B", "A, B and C".
export function joinNames(items) {
    if (items.length <= 1) return items.join("");
    return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

// Full names read better, but four of them don't fit in a notification:
// past two games, use the short badges (GI, HSR...).
function gameName(names, gid, many) {
    const n = (names && names[gid]) || {};
    return (many ? n.badge : n.name) || n.name || n.badge || gid;
}

function leftSummary(rows, names) {
    const many = rows.length > 2;
    return rows.map(r => `${gameName(names, r.gid, many)}: ${r.left} left`).join(" · ");
}

// Games in `check.games` that still have something left in the list at `at`.
function behindRows(check, ctx, at) {
    return (check.games || [])
        .map(gid => ({ gid, p: listProgress(ctx.progress, gid, check.list, at) }))
        .filter(r => r.p && r.p.left > 0)
        .map(r => ({ gid: r.gid, left: r.p.left }));
}

// -> { title, body, game } | null. `game` is the game a tap should open.
export function resolveCheck(check, ctx, at) {
    if (!check || typeof check !== "object") return null;
    const names = ctx.names || {};
    const w = listWords(check.list);

    if (check.kind === "reset") {
        const games = check.games || [];
        if (!games.length) return null;
        const body = games.length === 1
            ? `${gameName(names, games[0], false)}'s ${w.lower} are ready.`
            : `${w.upper} are ready in ${joinNames(games.map(g => gameName(names, g, games.length > 2)))}.`;
        return { title: w.reset, body, game: games[0] };
    }

    if (check.kind === "check") {
        const rows = behindRows(check, ctx, at);
        if (check.cond === "any" && !rows.length) return null;
        if (check.cond === "under") {
            let done = 0, total = 0;
            for (const gid of check.games || []) {
                const p = listProgress(ctx.progress, gid, check.list, at);
                if (p) { done += p.done; total += p.total; }
            }
            if (!total || (done / total) * 100 >= (check.pct || 0)) return null;
        }
        const label = String(check.label || "").trim();
        const title = label || (rows.length ? `${w.upper} unfinished` : `${w.upper} check-in`);
        const body = rows.length ? leftSummary(rows, names) : `All your ${w.lower} are done.`;
        return { title, body, game: rows.length ? rows[0].gid : (check.games || [])[0] };
    }

    if (check.kind === "deadline") {
        const rows = behindRows(check, ctx, at);
        if (!rows.length) return null;
        return { title: `${w.reset} tomorrow`, body: leftSummary(rows, names), game: rows[0].gid };
    }

    if (check.kind === "challenge") {
        const done = ctx.progress && ctx.progress.challenges || {};
        if (Object.prototype.hasOwnProperty.call(done, check.id)) {
            const until = done[check.id];
            if (!Number.isFinite(until) || at < until) return null;
        }
        return {
            title: `${check.name} ends tomorrow`,
            body: `${gameName(names, check.gid, false)}: not done yet.`,
            game: check.gid,
        };
    }

    return null;
}
