process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    migratePushCfg, buildOccurrences, validateReminder, describeReminder, customReminder,
    resetReminder, deadlineReminder, defaultReminders, newReminderId, usesDays, CONFIG_VERSION,
} from "../lib/reminders.js";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
// 2026-12-02 is a Wednesday.
const WED_NOON = local(2026, 12, 2, 12);
const cfgOf = (...reminders) => ({ version: CONFIG_VERSION, offGames: [], reminders });
const GAMES = [
    { id: "gi", badge: "GI", daily: ["a"], weekly: ["b"], monthly: ["c"] },
    { id: "hsr", badge: "HSR", daily: ["a"], weekly: ["b"], monthly: ["c"] },
    { id: "pp", badge: "PP", resetHour: 6, daily: ["x"] },
];
const build = (cfg, opts = {}) => buildOccurrences(cfg, { now: WED_NOON, games: GAMES, ...opts });
const hour = (o) => new Date(o.at).getHours();

test("migration: v1 prefs and check-ins carry over", () => {
    const cfg = migratePushCfg({
        subscribed: true, deviceId: "abc",
        prefs: { daily: true, weekly: false, monthly: true, nudges: true },
        checkpoints: ["17:00", "20:30", "bad"],
    });
    assert.equal(cfg.version, CONFIG_VERSION);
    assert.equal(cfg.subscribed, true);
    assert.equal(cfg.deviceId, "abc");
    const byId = Object.fromEntries(cfg.reminders.map(r => [r.id, r]));
    assert.equal(byId["reset-d"].enabled, true);
    assert.equal(byId["reset-w"].enabled, false);
    assert.equal(byId["reset-m"].enabled, true);
    const custom = cfg.reminders.filter(r => r.kind === "custom");
    assert.deepEqual(custom.map(r => r.time), ["17:00", "20:30"]);
    assert.ok(custom.every(r => r.enabled && r.condition === "under" && r.pct === 20 && r.list === "d"));
});

test("migration: v2 keeps its reminders and meaning, and gains the last calls", () => {
    const v2 = {
        version: 2, subscribed: true,
        reminders: [
            { id: "reset-d", kind: "reset", cadence: "d", enabled: false, at: "09:00" },
            { id: "r1", kind: "custom", enabled: true, label: "", days: [0], mode: "fixed", time: "20:00", from: "12:00", to: "22:00", condition: "behind" },
            { id: "r2", kind: "custom", enabled: true, label: "Hi", days: [1], mode: "random", time: "20:00", from: "12:00", to: "22:00", condition: "always" },
        ],
    };
    const cfg = migratePushCfg(v2);
    assert.equal(cfg.version, CONFIG_VERSION);
    assert.deepEqual(cfg.offGames, []);
    const byId = Object.fromEntries(cfg.reminders.map(r => [r.id, r]));
    assert.equal(byId["reset-d"].at, "09:00");
    assert.equal(byId["reset-d"].enabled, false);
    assert.ok(byId["reset-w"], "missing reset reminders are filled in");
    assert.deepEqual(["deadline-w", "deadline-m", "deadline-a"].map(id => byId[id].enabled), [false, false, false]);
    assert.equal(byId.r1.condition, "under");
    assert.equal(byId.r1.pct, 20);
    assert.equal(byId.r2.condition, "always");
    assert.equal(byId.r2.label, "Hi");
    assert.deepEqual(byId.r2.skipGames, []);
});

test("migration: empty config gets defaults, v3 config is kept", () => {
    assert.deepEqual(migratePushCfg({}).reminders, defaultReminders());
    const mine = cfgOf(resetReminder("d", false), customReminder("r7", { label: "Mine", skipGames: ["pp"] }));
    mine.offGames = ["hsr"];
    const again = migratePushCfg(mine);
    assert.equal(again.reminders.length, 7, "3 resets + 3 last calls + 1 custom");
    assert.equal(again.reminders.find(r => r.id === "reset-d").enabled, false);
    assert.deepEqual(again.reminders.find(r => r.id === "r7").skipGames, ["pp"]);
    assert.deepEqual(again.offGames, ["hsr"]);
});

test("validation", () => {
    assert.equal(validateReminder(customReminder("r1")), null);
    assert.ok(validateReminder(customReminder("r1", { days: [] })));
    assert.ok(validateReminder(customReminder("r1", { time: "25:00" })));
    assert.ok(validateReminder(customReminder("r1", { mode: "random", from: "22:00", to: "12:00" })));
    assert.equal(validateReminder(customReminder("r1", { mode: "random", from: "12:00", to: "13:00" })), null);
    assert.ok(validateReminder(customReminder("r1", { mode: "before", before: 0 })));
    assert.ok(validateReminder(customReminder("r1", { mode: "before", before: 13 })));
    assert.equal(validateReminder(customReminder("r1", { mode: "before", before: 3 })), null);
    assert.equal(validateReminder(customReminder("r1", { mode: "before", list: "w", days: [] })), null, "weekly before-reset has no days");
    assert.ok(validateReminder(customReminder("r1", { condition: "under", pct: 100 })));
    assert.ok(validateReminder(customReminder("r1", { list: "x" })));
    assert.equal(validateReminder({ ...resetReminder("d"), at: "09:00" }), null);
    assert.ok(validateReminder({ ...resetReminder("d"), at: "later" }));
    assert.ok(validateReminder({ ...deadlineReminder("w"), time: "" }));
    assert.match(validateReminder(customReminder("r1", { skipGames: ["gi", "hsr"] }), ["gi", "hsr"]), /game/);
    assert.equal(validateReminder(customReminder("r1", { skipGames: ["gi"] }), ["gi", "hsr"]), null);
});

test("newReminderId picks the first free id", () => {
    assert.equal(newReminderId([{ id: "r1" }, { id: "r3" }]), "r2");
});

test("daily reset at reset time: one per reset hour, games that share it together", () => {
    const occ = build(cfgOf(resetReminder("d")), { days: 2 });
    assert.deepEqual(occ.map(o => [hour(o), o.check.games]), [
        [4, ["gi", "hsr"]], [6, ["pp"]],
        [4, ["gi", "hsr"]], [6, ["pp"]],
    ]);
    assert.ok(occ.every(o => o.check.kind === "reset" && o.check.list === "d"));
    assert.equal(new Set(occ.map(o => o.key)).size, occ.length, "unique keys");
    assert.equal(occ[0].key.split("@")[0], "reset-d", "the Worker's tag is the reminder id");
});

test("reset reminder at a set time: one notification for every game", () => {
    const occ = build(cfgOf({ ...resetReminder("d"), at: "13:00" }), { days: 2 });
    assert.equal(occ[0].at, local(2026, 12, 2, 13).getTime(), "today, since the reset already passed");
    assert.deepEqual(occ[0].check.games, ["gi", "hsr", "pp"]);
});

test("a set time before a game's reset belongs to the night after", () => {
    const occ = build(cfgOf({ ...resetReminder("d"), at: "05:00" }), { days: 2 });
    // 05:00 is after the 4am reset (same day) but before Petit Planet's 6am (night after).
    const first = occ.find(o => o.at === local(2026, 12, 3, 5).getTime());
    assert.deepEqual(first.check.games, ["gi", "hsr", "pp"]);
});

test("weekly and monthly reset reminders skip games without those lists", () => {
    const occ = build(cfgOf({ ...resetReminder("w"), at: "09:00" }, resetReminder("m")), { days: 40 });
    const weekly = occ.filter(o => o.key.startsWith("reset-w"));
    const monthly = occ.filter(o => o.key.startsWith("reset-m"));
    assert.ok(weekly.length >= 5);
    for (const o of weekly) {
        assert.equal(new Date(o.at).getDay(), 1);
        assert.equal(hour(o), 9);
        assert.deepEqual(o.check.games, ["gi", "hsr"]);
    }
    assert.deepEqual(monthly.map(o => o.at), [local(2027, 1, 1, 4).getTime()]);
});

test("skipGames and offGames leave games out", () => {
    const cfg = cfgOf({ ...resetReminder("d"), skipGames: ["hsr"] });
    cfg.offGames = ["pp"];
    const occ = build(cfg, { days: 1 });
    assert.ok(occ.length > 0);
    assert.ok(occ.every(o => o.check.games.join() === "gi"));
});

test("custom fixed reminders respect weekday chips and carry their check", () => {
    const r = customReminder("r1", { time: "18:00", days: [0, 2, 4], condition: "under", pct: 30, list: "w", label: "Bosses" });
    const occ = build(cfgOf(r), { days: 7 });
    assert.deepEqual(occ.map(o => new Date(o.at).getDay()), [3, 5, 1]);
    assert.ok(occ.every(o => hour(o) === 18));
    assert.deepEqual(occ[0].check, { kind: "check", list: "w", games: ["gi", "hsr"], cond: "under", pct: 30, label: "Bosses" });
    assert.equal(occ[0].key, "r1@2026-12-02");
});

test("past times today are skipped, the horizon is respected", () => {
    const occ = build(cfgOf(customReminder("r1", { time: "08:00" })), { days: 2 });
    assert.deepEqual(occ.map(o => o.at), [local(2026, 12, 3, 8).getTime(), local(2026, 12, 4, 8).getTime()]);
});

test("random reminders stay inside the window, are stable, and vary by day", () => {
    const r = customReminder("r1", { mode: "random", from: "12:30", to: "22:00" });
    const a = build(cfgOf(r), { days: 20 });
    const b = build(cfgOf(r), { days: 20, now: new Date(WED_NOON.getTime() + 60000) });
    for (const o of a) {
        const d = new Date(o.at);
        const min = d.getHours() * 60 + d.getMinutes();
        assert.ok(min >= 12 * 60 + 30 && min < 22 * 60, `${d} outside window`);
    }
    const common = a.filter(o => b.some(x => x.key === o.key));
    assert.ok(common.length >= 19);
    for (const o of common) assert.equal(o.at, b.find(x => x.key === o.key).at, "same day, same time");
    const minutes = new Set(a.map(o => new Date(o.at).getHours() * 60 + new Date(o.at).getMinutes()));
    assert.ok(minutes.size > 10, "times differ across days");
});

test("before reset: counted from each game's own reset", () => {
    const r = customReminder("r1", { mode: "before", before: 2 });
    const occ = build(cfgOf(r), { days: 1 });
    assert.deepEqual(occ.map(o => [new Date(o.at).getDate(), hour(o), o.check.games]), [
        [3, 2, ["gi", "hsr"]],
        [3, 4, ["pp"]],
    ]);
    assert.equal(new Set(occ.map(o => o.key)).size, 2);
});

test("before reset: weekday chips pick the game day that's ending", () => {
    // Only Wednesday: Wednesday's dailies end Thursday 4am/6am.
    const r = customReminder("r1", { mode: "before", before: 1, days: [2] });
    const occ = build(cfgOf(r), { days: 8 });
    assert.ok(occ.length >= 2);
    assert.ok(occ.every(o => new Date(o.at).getDay() === 4), "fires early Thursday");
});

test("before reset for weeklies: once a week, days don't apply", () => {
    const r = customReminder("r1", { mode: "before", before: 6, list: "w", days: [] });
    assert.equal(usesDays(r), false);
    const occ = build(cfgOf(r), { days: 14 });
    assert.deepEqual(occ.map(o => [new Date(o.at).getDay(), hour(o)]), [[0, 22], [0, 22]]);
    assert.ok(occ.every(o => o.check.games.join() === "gi,hsr"));
});

test("week ending: the day before the weekly reset, for games with weeklies", () => {
    const occ = build(cfgOf({ ...deadlineReminder("w", true), time: "20:00" }), { days: 14 });
    assert.deepEqual(occ.map(o => [new Date(o.at).getDay(), hour(o)]), [[0, 20], [0, 20]]);
    assert.deepEqual(occ[0].check, { kind: "deadline", list: "w", games: ["gi", "hsr"] });
});

test("month ending: the last day of the month", () => {
    const occ = build(cfgOf(deadlineReminder("m", true)), { days: 40 });
    assert.deepEqual(occ.map(o => o.at), [local(2026, 12, 31, 20).getTime()]);
});

test("challenge ending: the day before each season ends", () => {
    const challenges = [
        { gid: "gi", id: "gi-a-0", name: "Spiral Abyss", endTime: local(2026, 12, 16, 4).getTime() },
        { gid: "hsr", id: "hsr-a-ChallengeTypeBoss", name: "Apocalyptic Shadow", endTime: local(2026, 12, 2, 23).getTime() },
    ];
    const occ = build(cfgOf(deadlineReminder("a", true)), { days: 30, challenges });
    assert.deepEqual(occ.map(o => o.at), [local(2026, 12, 15, 20).getTime()], "the HSR one's day before already passed");
    assert.deepEqual(occ[0].check, { kind: "challenge", gid: "gi", id: "gi-a-0", name: "Spiral Abyss" });
    const skipped = build(cfgOf({ ...deadlineReminder("a", true), skipGames: ["gi"] }), { days: 30, challenges });
    assert.equal(skipped.length, 0);
});

test("older Workers get a plain fallback text", () => {
    const [reset] = build(cfgOf(resetReminder("d")), { days: 1 });
    assert.equal(reset.body, "Daily reset is here.");
    assert.equal(reset.onlyIfBehind, false);
    const [nudge] = build(cfgOf(customReminder("r1", { time: "20:00" })), { days: 1 });
    assert.equal(nudge.onlyIfBehind, true);
});

test("disabled or invalid reminders produce nothing; output is sorted with unique keys", () => {
    const occ = build(cfgOf(
        customReminder("r1", { enabled: false }),
        customReminder("r2", { mode: "random", from: "20:00", to: "10:00" }),
        resetReminder("d"),
        customReminder("r3", { time: "05:00" }),
        customReminder("r4", { mode: "before", before: 3 }),
        resetReminder("w"),
        deadlineReminder("w", true),
    ), { days: 14 });
    assert.ok(!occ.some(o => o.key.startsWith("r1@") || o.key.startsWith("r2@")));
    for (let i = 1; i < occ.length; i++) assert.ok(occ[i - 1].at <= occ[i].at);
    assert.equal(new Set(occ.map(o => o.key)).size, occ.length);
});

test("row descriptions", () => {
    assert.deepEqual(describeReminder(resetReminder("w")), { title: "Weekly reset", subtitle: "Mondays · at reset" });
    assert.equal(describeReminder({ ...resetReminder("d"), at: "09:00" }).subtitle, "Every day · 09:00");
    assert.deepEqual(
        describeReminder(customReminder("r1", { mode: "random", days: [5, 6] })),
        { title: "Random check-in · 12:00–22:00", subtitle: "Weekends · only if dailies unfinished" },
    );
    assert.equal(describeReminder(customReminder("r1", { days: [0, 1, 2, 3, 4], condition: "always" })).subtitle, "Weekdays");
    assert.deepEqual(
        describeReminder(customReminder("r1", { mode: "before", before: 1, list: "w", condition: "under", pct: 50 })),
        { title: "1 hour before reset", subtitle: "weeklies · only if under 50% done" },
    );
    assert.deepEqual(
        describeReminder(customReminder("r1", { label: "Resin", skipGames: ["pp"] }), GAMES),
        { title: "Resin", subtitle: "Every day · 20:00 · only if dailies unfinished · GI, HSR" },
    );
    assert.deepEqual(describeReminder(deadlineReminder("m")), { title: "Month ending", subtitle: "Last day of the month · 20:00" });
});
