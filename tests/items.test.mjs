import { test } from "node:test";
import assert from "node:assert/strict";
import { games } from "../data.js";
import {
    defaultHiddenIds, taskCounts, dailyProgressPct, toggleHidden, setListVisible,
    resetGameItems, listIds, progressByGame,
} from "../lib/items.js";

const GI = games.find(g => g.id === "gi");
const HSR = games.find(g => g.id === "hsr");
const freshState = () => ({ hidden: defaultHiddenIds(games), checked: {}, hideMonthly: false });

test("optional items are hidden by default, nothing else is", () => {
    const hidden = defaultHiddenIds(games);
    assert.ok(hidden.includes("gi-d-4")); // Traveler's Tales
    assert.ok(hidden.includes("gi-a-0")); // Spiral Abyss
    assert.ok(!hidden.includes("gi-d-0")); // Login
    assert.ok(!hidden.some(id => id.startsWith("hsr-")));
});

test("toggleHidden adds and removes without mutating", () => {
    const before = ["a"];
    const after = toggleHidden(before, "b");
    assert.deepEqual(before, ["a"]);
    assert.deepEqual(after, ["a", "b"]);
    assert.deepEqual(toggleHidden(after, "a"), ["b"]);
});

test("setListVisible shows or hides a whole list for one game only", () => {
    const hidden = setListVisible(["hsr-d-0", "gi-d-4"], GI, "d", false);
    for (const id of listIds(GI, "d")) assert.ok(hidden.includes(id));
    assert.ok(hidden.includes("hsr-d-0"));
    const shown = setListVisible(hidden, GI, "d", true);
    assert.ok(!shown.some(id => id.startsWith("gi-d-")));
    assert.ok(shown.includes("hsr-d-0"));
});

test("resetGameItems restores one game's defaults and leaves the rest alone", () => {
    const messy = ["gi", "gi-d-0", "gi-w-1", "hsr-w-0"]; // GI hidden as a game, plus odd items
    const reset = resetGameItems(messy, GI);
    assert.ok(reset.includes("gi"), "game-level hidden flag is kept");
    assert.ok(reset.includes("hsr-w-0"), "other games untouched");
    assert.ok(!reset.includes("gi-d-0"));
    assert.ok(!reset.includes("gi-w-1"));
    for (const id of defaultHiddenIds([GI])) assert.ok(reset.includes(id));
});

test("taskCounts ignores hidden tasks and honours hideMonthly", () => {
    const state = freshState();
    const all = taskCounts(HSR, state);
    assert.deepEqual(all, { done: 0, total: HSR.daily.length + HSR.weekly.length + HSR.monthly.length });
    state.checked["hsr-d-0"] = true;
    state.hidden.push("hsr-w-0");
    assert.deepEqual(taskCounts(HSR, state), { done: 1, total: all.total - 1 });
    state.hideMonthly = true;
    assert.equal(taskCounts(HSR, state).total, all.total - 1 - HSR.monthly.length);
});

test("dailyProgressPct counts visible dailies of shown games only", () => {
    const state = freshState();
    state.hidden.push("gi", "hi3", "zzz", "pp"); // only HSR shown: 2 dailies
    assert.equal(dailyProgressPct(games, state), 0);
    state.checked["hsr-d-0"] = true;
    assert.equal(dailyProgressPct(games, state), 50);
    state.hidden.push("hsr-d-1");
    assert.equal(dailyProgressPct(games, state), 100);
    state.hidden.push("hsr-d-0");
    assert.equal(dailyProgressPct(games, state), 100, "nothing to do counts as done");
});

test("progressByGame: per game and list, with when each list resets", () => {
    const state = freshState();
    state.hidden.push("hi3");
    state.checked["hsr-d-0"] = true;
    state.checked["pp-d-0"] = true;
    const now = new Date(2026, 11, 2, 5); // 5am: past the 4am reset, before Petit Planet's 6am
    const p = progressByGame(games, state, now);
    assert.equal(p.hi3, undefined, "hidden games are left out");
    assert.deepEqual(p.hsr.d, { done: 1, total: 2, until: new Date(2026, 11, 3, 4).getTime() });
    assert.equal(p.pp.d.until, new Date(2026, 11, 2, 6).getTime());
    assert.equal(p.pp.d.done, 1);
    assert.equal(p.pp.w, undefined, "no weekly list, no weekly entry");
    const ppVisible = games.find(g => g.id === "pp").daily.filter(t => typeof t === "string").length;
    assert.equal(p.pp.d.total, ppVisible, "optional tasks are hidden by default");
});
