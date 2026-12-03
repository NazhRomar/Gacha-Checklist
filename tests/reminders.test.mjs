process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    migratePushCfg, buildOccurrences, validateReminder, describeReminder, customReminder,
    resetReminder, defaultReminders, newReminderId, CONFIG_VERSION, NUDGE_MESSAGE,
} from "../lib/reminders.js";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
// 2026-12-02 is a Wednesday.
const WED_NOON = local(2026, 12, 2, 12);
const cfgOf = (...reminders) => ({ version: CONFIG_VERSION, reminders });

test("migration: v1 prefs and check-ins carry over", () => {
    const v2 = migratePushCfg({
        subscribed: true, deviceId: "abc",
        prefs: { daily: true, weekly: false, monthly: true, nudges: true },
        checkpoints: ["17:00", "20:30", "bad"],
    });
    assert.equal(v2.version, CONFIG_VERSION);
    assert.equal(v2.subscribed, true);
    assert.equal(v2.deviceId, "abc");
    const byId = Object.fromEntries(v2.reminders.map(r => [r.id, r]));
    assert.equal(byId["reset-d"].enabled, true);
    assert.equal(byId["reset-w"].enabled, false);
    assert.equal(byId["reset-m"].enabled, true);
    const custom = v2.reminders.filter(r => r.kind === "custom");
    assert.deepEqual(custom.map(r => r.time), ["17:00", "20:30"]);
    assert.ok(custom.every(r => r.enabled && r.condition === "behind" && r.mode === "fixed"));
});

test("migration: nudges off means check-ins come over disabled", () => {
    const v2 = migratePushCfg({ prefs: { daily: true, nudges: false }, checkpoints: ["17:00"] });
    assert.equal(v2.reminders.find(r => r.kind === "custom").enabled, false);
});

test("migration: empty config gets defaults, v2 config is kept", () => {
    const fresh = migratePushCfg({});
    assert.deepEqual(fresh.reminders, defaultReminders());
    const mine = cfgOf(resetReminder("d", false), customReminder("r7", { label: "Mine" }));
    const again = migratePushCfg(mine);
    assert.equal(again.reminders.length, 4, "missing reset reminders are filled in");
    assert.equal(again.reminders.find(r => r.id === "reset-d").enabled, false);
    assert.equal(again.reminders.find(r => r.id === "r7").label, "Mine");
});

test("validation", () => {
    assert.equal(validateReminder(customReminder("r1")), null);
    assert.ok(validateReminder(customReminder("r1", { days: [] })));
    assert.ok(validateReminder(customReminder("r1", { time: "25:00" })));
    assert.ok(validateReminder(customReminder("r1", { mode: "random", from: "22:00", to: "12:00" })));
    assert.ok(validateReminder(customReminder("r1", { mode: "random", from: "12:00", to: "12:00" })));
    assert.equal(validateReminder(customReminder("r1", { mode: "random", from: "12:00", to: "13:00" })), null);
    assert.equal(validateReminder({ ...resetReminder("d"), at: "09:00" }), null);
    assert.ok(validateReminder({ ...resetReminder("d"), at: "later" }));
});

test("newReminderId picks the first free id", () => {
    assert.equal(newReminderId([{ id: "r1" }, { id: "r3" }]), "r2");
});

test("daily reset at reset time: every 4am inside the horizon", () => {
    const occ = buildOccurrences(cfgOf(resetReminder("d")), { now: WED_NOON, days: 3 });
    assert.deepEqual(occ.map(o => o.at), [
        local(2026, 12, 3, 4).getTime(),
        local(2026, 12, 4, 4).getTime(),
        local(2026, 12, 5, 4).getTime(),
    ]);
    assert.ok(occ.every(o => !o.onlyIfBehind));
});

test("reset reminder at a set time still fires today if the reset already passed", () => {
    const r = { ...resetReminder("d"), at: "13:00" };
    const occ = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 2 });
    assert.equal(occ[0].at, local(2026, 12, 2, 13).getTime());
    assert.equal(occ[0].key, "reset-d@2026-12-02");
});

test("weekly and monthly reset reminders land on Mondays and the 1st", () => {
    const occ = buildOccurrences(cfgOf({ ...resetReminder("w"), at: "09:00" }, resetReminder("m")), { now: WED_NOON, days: 40 });
    const weekly = occ.filter(o => o.key.startsWith("reset-w"));
    const monthly = occ.filter(o => o.key.startsWith("reset-m"));
    assert.ok(weekly.length >= 5);
    for (const o of weekly) {
        const d = new Date(o.at);
        assert.equal(d.getDay(), 1);
        assert.equal(d.getHours(), 9);
    }
    assert.deepEqual(monthly.map(o => o.at), [local(2027, 1, 1, 4).getTime()]);
});

test("a set time before 4am belongs to the night after the reset", () => {
    const occ = buildOccurrences(cfgOf({ ...resetReminder("d"), at: "01:00" }), { now: WED_NOON, days: 2 });
    assert.equal(occ[0].at, local(2026, 12, 3, 1).getTime());
});

test("custom fixed reminders respect weekday chips", () => {
    const r = customReminder("r1", { time: "18:00", days: [0, 2, 4], condition: "always" }); // Mon, Wed, Fri
    const occ = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 7 });
    assert.deepEqual(occ.map(o => new Date(o.at).getDay()), [3, 5, 1]);
    assert.ok(occ.every(o => new Date(o.at).getHours() === 18));
});

test("past times today are skipped, the horizon is respected", () => {
    const r = customReminder("r1", { time: "08:00", condition: "always" });
    const occ = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 2 });
    assert.deepEqual(occ.map(o => o.at), [local(2026, 12, 3, 8).getTime(), local(2026, 12, 4, 8).getTime()]);
});

test("random reminders stay inside the window, are stable, and vary by day", () => {
    const r = customReminder("r1", { mode: "random", from: "12:30", to: "22:00", condition: "always" });
    const a = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 20 });
    const b = buildOccurrences(cfgOf(r), { now: new Date(WED_NOON.getTime() + 60000), days: 20 });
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

test("'only if unfinished' on the device: today dropped when ahead, future days kept", () => {
    const r = customReminder("r1", { time: "20:00", condition: "behind" });
    const ahead = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 3, progressPct: 50 });
    assert.ok(!ahead.some(o => o.key === "r1@2026-12-02"));
    assert.ok(ahead.some(o => o.key === "r1@2026-12-03"));
    const behind = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 3, progressPct: 10 });
    assert.ok(behind.some(o => o.key === "r1@2026-12-02"));
    assert.equal(behind[0].body, NUDGE_MESSAGE);
    assert.ok(behind.every(o => !o.onlyIfBehind));
});

test("'only if unfinished' for the Worker: kept and flagged", () => {
    const r = customReminder("r1", { time: "20:00", condition: "behind" });
    const occ = buildOccurrences(cfgOf(r), { now: WED_NOON, days: 2, progressPct: 90, evaluateCondition: false });
    assert.equal(occ.length, 2);
    assert.ok(occ.every(o => o.onlyIfBehind));
});

test("disabled or invalid reminders produce nothing; output is sorted with unique keys", () => {
    const occ = buildOccurrences(cfgOf(
        customReminder("r1", { enabled: false }),
        customReminder("r2", { mode: "random", from: "20:00", to: "10:00" }),
        resetReminder("d"),
        customReminder("r3", { time: "05:00", condition: "always" }),
        resetReminder("w"),
    ), { now: WED_NOON, days: 14 });
    assert.ok(!occ.some(o => o.key.startsWith("r1@") || o.key.startsWith("r2@")));
    for (let i = 1; i < occ.length; i++) assert.ok(occ[i - 1].at <= occ[i].at);
    assert.equal(new Set(occ.map(o => o.key)).size, occ.length);
});

test("labels are used as the notification text and row title", () => {
    const r = customReminder("r1", { label: "Spend resin", time: "21:00", condition: "always" });
    assert.equal(buildOccurrences(cfgOf(r), { now: WED_NOON, days: 1 })[0].body, "Spend resin");
    assert.deepEqual(describeReminder(r), { title: "Spend resin", subtitle: "Every day · 21:00" });
});

test("row descriptions", () => {
    assert.deepEqual(describeReminder(resetReminder("w")), { title: "Weekly reset", subtitle: "Mondays · at reset (04:00)" });
    assert.equal(describeReminder({ ...resetReminder("d"), at: "09:00" }).subtitle, "Every day · 09:00");
    assert.deepEqual(
        describeReminder(customReminder("r1", { mode: "random", days: [5, 6] })),
        { title: "Random check-in · 12:00–22:00", subtitle: "Weekends · only if dailies unfinished" },
    );
    assert.equal(describeReminder(customReminder("r1", { days: [0, 1, 2, 3, 4], condition: "always" })).subtitle, "Weekdays");
});
