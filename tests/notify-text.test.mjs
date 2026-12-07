import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveCheck, joinNames, listProgress } from "../lib/notify-text.js";

const T = 1_000_000;
const names = {
    gi: { name: "Genshin Impact", badge: "GI" },
    hsr: { name: "Honkai: Star Rail", badge: "HSR" },
    zzz: { name: "Zenless Zone Zero", badge: "ZZZ" },
    pp: { name: "Petit Planet", badge: "PP" },
};
const progress = {
    games: {
        gi: { d: { done: 2, total: 4, until: T + 100 }, w: { done: 0, total: 7, until: T + 1000 } },
        hsr: { d: { done: 2, total: 2, until: T + 100 } },
        zzz: { d: { done: 0, total: 5, until: T + 100 } },
        pp: { d: { done: 10, total: 10, until: T + 50 } },
    },
    challenges: { "gi-a-0": T + 500 },
};
const ctx = { progress, names };

test("joinNames", () => {
    assert.equal(joinNames(["A"]), "A");
    assert.equal(joinNames(["A", "B"]), "A and B");
    assert.equal(joinNames(["A", "B", "C"]), "A, B and C");
});

test("progress expires at the list's reset", () => {
    assert.deepEqual(listProgress(progress, "pp", "d", T), { done: 10, total: 10, left: 0 });
    assert.deepEqual(listProgress(progress, "pp", "d", T + 50), { done: 0, total: 10, left: 10 });
    assert.equal(listProgress(progress, "pp", "w", T), null);
});

test("reset: names the games", () => {
    assert.deepEqual(resolveCheck({ kind: "reset", list: "d", games: ["pp"] }, ctx, T),
        { title: "Daily reset", body: "Petit Planet's dailies are ready.", game: "pp" });
    assert.equal(resolveCheck({ kind: "reset", list: "d", games: ["gi", "hsr", "zzz"] }, ctx, T).body,
        "Dailies are ready in GI, HSR and ZZZ.");
    assert.equal(resolveCheck({ kind: "reset", list: "w", games: ["gi", "hsr"] }, ctx, T).body,
        "Weeklies are ready in Genshin Impact and Honkai: Star Rail.");
});

test("check-in 'if unfinished': lists only the games with something left", () => {
    const check = { kind: "check", list: "d", games: ["gi", "hsr", "zzz"], cond: "any" };
    assert.deepEqual(resolveCheck(check, ctx, T), {
        title: "Dailies unfinished",
        body: "Genshin Impact: 2 left · Zenless Zone Zero: 5 left",
        game: "gi",
    });
    assert.equal(resolveCheck({ ...check, games: ["hsr"] }, ctx, T), null, "all done: skipped");
    assert.ok(resolveCheck({ ...check, games: ["pp"] }, ctx, T + 60), "after Petit Planet's reset it counts as undone");
});

test("check-in 'if under X%': the chosen games together", () => {
    const check = { kind: "check", list: "d", games: ["gi", "hsr"], cond: "under", pct: 50 };
    assert.equal(resolveCheck(check, ctx, T), null, "4 of 6 done is over 50%");
    assert.ok(resolveCheck({ ...check, pct: 70 }, ctx, T));
    assert.ok(resolveCheck(check, ctx, T + 200), "after the reset nothing is done");
});

test("check-in 'always' with a label", () => {
    const check = { kind: "check", list: "d", games: ["hsr"], cond: "always", label: "Spend fuel" };
    assert.deepEqual(resolveCheck(check, ctx, T), { title: "Spend fuel", body: "All your dailies are done.", game: "hsr" });
});

test("more than two games use the short badges", () => {
    const check = { kind: "check", list: "d", games: ["gi", "zzz", "pp"], cond: "any" };
    assert.equal(resolveCheck(check, ctx, T + 60).body, "GI: 2 left · ZZZ: 5 left · PP: 10 left");
});

test("deadline: only while something is left", () => {
    const check = { kind: "deadline", list: "w", games: ["gi"] };
    assert.deepEqual(resolveCheck(check, ctx, T), { title: "Weekly reset tomorrow", body: "Genshin Impact: 7 left", game: "gi" });
    assert.equal(resolveCheck({ ...check, games: ["hsr"] }, ctx, T), null);
});

test("challenge: skipped while checked off this season", () => {
    const check = { kind: "challenge", gid: "gi", id: "gi-a-0", name: "Spiral Abyss" };
    assert.equal(resolveCheck(check, ctx, T), null);
    assert.deepEqual(resolveCheck(check, ctx, T + 600), { title: "Spiral Abyss ends tomorrow", body: "Genshin Impact: not done yet.", game: "gi" });
    assert.ok(resolveCheck({ ...check, id: "gi-a-1", name: "Imaginarium Theater" }, ctx, T));
});

test("nothing known or a bad check: skipped", () => {
    assert.equal(resolveCheck({ kind: "check", list: "d", games: ["gi"], cond: "any" }, { progress: null, names }, T), null);
    assert.equal(resolveCheck(null, ctx, T), null);
    assert.equal(resolveCheck({ kind: "nope" }, ctx, T), null);
});
