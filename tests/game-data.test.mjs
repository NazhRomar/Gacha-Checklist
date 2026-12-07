import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as data from "../data.js";
import { gameDataProblem, sameGameData, SUPPORTED_DATA_FORMAT } from "../lib/game-data.js";

const bundled = data.games;
// A deep copy shaped like an imported data.js module, to break one thing at a time.
const copy = () => ({ DATA_FORMAT: data.DATA_FORMAT, games: structuredClone(bundled) });
const game = (mod, id) => mod.games.find(g => g.id === id);

test("the app's own data.js passes", () => {
    assert.equal(gameDataProblem(data, bundled), null);
    assert.equal(data.DATA_FORMAT, SUPPORTED_DATA_FORMAT);
});

test("data.js imports nothing (the app loads it from a blob URL)", () => {
    const src = readFileSync(new URL("../data.js", import.meta.url), "utf8");
    assert.doesNotMatch(src, /^\s*import\b/m);
});

test("a list with an added task or a renamed one is accepted", () => {
    const mod = copy();
    game(mod, "hsr").weekly.push("Something New");
    game(mod, "gi").weekly[0] = "Weekly Bosses";
    assert.equal(gameDataProblem(mod, bundled), null);
    assert.equal(sameGameData(mod.games, bundled), false);
});

test("a newer format is left for a newer app", () => {
    const mod = copy();
    mod.DATA_FORMAT = SUPPORTED_DATA_FORMAT + 1;
    assert.match(gameDataProblem(mod, bundled), /newer app/);
    assert.match(gameDataProblem({ games: bundled }, bundled), /DATA_FORMAT/);
});

test("the set of games must match the app's", () => {
    const missing = copy();
    missing.games = missing.games.filter(g => g.id !== "hsr");
    assert.match(gameDataProblem(missing, bundled), /expected/);
    const extra = copy();
    extra.games.push({ id: "wuwa", name: "Other", daily: [] });
    assert.match(gameDataProblem(extra, bundled), /expected/);
});

test("tasks the app looks up by name can't go missing", () => {
    const noResin = copy();
    game(noResin, "gi").daily = game(noResin, "gi").daily.filter(t => t !== "Resin");
    assert.match(gameDataProblem(noResin, bundled), /missing "Resin"/);

    const noErrandsLogin = copy();
    const errands = game(noErrandsLogin, "zzz").daily.find(t => t.label === "Errands");
    errands.sub = errands.sub.filter(s => s !== "Login");
    assert.match(gameDataProblem(noErrandsLogin, bundled), /Login/);
});

test("malformed tasks are refused", () => {
    const cases = [
        mod => game(mod, "hsr").daily.push(""),
        mod => game(mod, "hsr").daily.push(42),
        mod => game(mod, "hsr").daily.push({ optional: true }),
        mod => game(mod, "hsr").daily.push({ label: "X", optional: "yes" }),
        mod => game(mod, "hsr").daily.push({ label: "X", sub: ["ok", 3] }),
        mod => { game(mod, "hsr").weekly = "Echo of War"; },
    ];
    for (const breakIt of cases) {
        const mod = copy();
        breakIt(mod);
        assert.notEqual(gameDataProblem(mod, bundled), null, breakIt.toString());
    }
});

test("sameGameData compares content, not identity", () => {
    assert.equal(sameGameData(copy().games, bundled), true);
});

test("Petit Planet is there, resetting at 6am with dailies only", () => {
    const pp = bundled.find(g => g.id === "pp");
    assert.ok(pp);
    assert.equal(pp.resetHour, 6);
    assert.ok(pp.daily.length > 0);
    assert.equal(pp.weekly, undefined);
    assert.equal(pp.monthly, undefined);
});

test("resetHour must be a whole hour from 0 to 23", () => {
    for (const bad of [24, -1, 6.5, "6"]) {
        const mod = copy();
        game(mod, "pp").resetHour = bad;
        assert.match(gameDataProblem(mod, bundled), /resetHour/, String(bad));
    }
    const fine = copy();
    game(fine, "hsr").resetHour = 0;
    assert.equal(gameDataProblem(fine, bundled), null);
});
