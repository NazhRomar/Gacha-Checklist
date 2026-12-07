process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import { dueResets } from "../lib/resets.js";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const GAMES = [
    { id: "gi", daily: ["a"], weekly: ["b"], monthly: ["c"] },
    { id: "pp", resetHour: 6, daily: ["x"] },
];
const keys = (due) => due.map(d => `${d.gid}-${d.type}`);

// 2026-12-02 is a Wednesday.
test("opening at 5am clears the 4am game's dailies but not Petit Planet's", () => {
    const yesterdayNoon = local(2026, 12, 1, 12).getTime();
    const state = { lastResets: { "gi-d": yesterdayNoon, "gi-w": yesterdayNoon, "gi-m": yesterdayNoon, "pp-d": yesterdayNoon, "pp-w": yesterdayNoon, "pp-m": yesterdayNoon } };
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 2, 5))), ["gi-d"]);
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 2, 6, 1))), ["gi-d", "pp-d"]);
});

test("after a reset is recorded it isn't due again until the next one", () => {
    const at = local(2026, 12, 2, 6, 1).getTime();
    const state = { lastResets: { "gi-d": at, "gi-w": at, "gi-m": at, "pp-d": at, "pp-w": at, "pp-m": at } };
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 3, 3))), []);
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 3, 4))), ["gi-d"]);
});

test("saves from before per-game resets fall back to lastD / lastW / lastM", () => {
    const state = {
        lastD: local(2026, 12, 2, 4, 30).getTime(),
        lastW: local(2026, 11, 30, 9).getTime(),
        lastM: local(2026, 12, 1, 9).getTime(),
    };
    // 5am: the 4am daily already ran (lastD), Petit Planet's 6am hasn't come.
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 2, 5))), []);
    // 7am: Petit Planet's reset has now passed since lastD.
    assert.deepEqual(keys(dueResets(GAMES, state, local(2026, 12, 2, 7))), ["pp-d"]);
});

test("daily comes before weekly for a game (the streak needs that order)", () => {
    const due = dueResets(GAMES, { lastResets: {} }, local(2026, 12, 7, 12));
    assert.deepEqual(keys(due).slice(0, 3), ["gi-d", "gi-w", "gi-m"]);
    assert.equal(due[1].at, local(2026, 12, 7, 4).getTime());
});
