// Pin a timezone with DST so the 4am boundaries are deterministic.
process.env.TZ = "America/New_York";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
    getReset, stepReset, resetsFromCurrent, gameDay, mondayIndex, isValidHHMM,
    hhmmToMinutes, minutesToHHMM, dateKey, seededRandom, abyssSeasonStart,
    currentReset, resetHourOf, RESET_HOUR,
} from "../lib/time.js";

const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);

test("daily reset: before 4am is today 4am, after is tomorrow 4am", () => {
    assert.equal(getReset("d", local(2026, 12, 3, 3, 59)), local(2026, 12, 3, 4).getTime());
    assert.equal(getReset("d", local(2026, 12, 3, 4, 0)), local(2026, 12, 4, 4).getTime());
    assert.equal(getReset("d", local(2026, 12, 3, 22)), local(2026, 12, 4, 4).getTime());
});

test("weekly reset lands on the next Monday 4am", () => {
    // 2026-12-02 is a Wednesday.
    assert.equal(getReset("w", local(2026, 12, 2, 12)), local(2026, 12, 7, 4).getTime());
    // Monday before 4am -> that same Monday.
    assert.equal(getReset("w", local(2026, 12, 7, 2)), local(2026, 12, 7, 4).getTime());
    // Monday after 4am -> next Monday.
    assert.equal(getReset("w", local(2026, 12, 7, 5)), local(2026, 12, 14, 4).getTime());
});

test("monthly reset is the 1st at 4am, rolling over the year", () => {
    assert.equal(getReset("m", local(2026, 12, 15)), local(2027, 1, 1, 4).getTime());
    assert.equal(getReset("m", local(2027, 1, 1, 3)), local(2027, 1, 1, 4).getTime());
});

test("resets stay on 4am across a DST change", () => {
    // US DST starts 2027-03-14.
    const resets = resetsFromCurrent("d", 4, local(2027, 3, 13, 12));
    for (const at of resets) assert.equal(new Date(at).getHours(), 4);
    assert.equal(new Date(stepReset("d", local(2027, 3, 13, 4).getTime(), 1)).getHours(), 4);
});

test("resetsFromCurrent starts with the reset already in effect", () => {
    const [first, second] = resetsFromCurrent("d", 2, local(2026, 12, 3, 10));
    assert.equal(first, local(2026, 12, 3, 4).getTime());
    assert.equal(second, local(2026, 12, 4, 4).getTime());
});

test("gameDay treats midnight-4am as the previous day", () => {
    assert.equal(gameDay(local(2026, 12, 3, 2)).getDate(), 2);
    assert.equal(gameDay(local(2026, 12, 3, 4)).getDate(), 3);
});

test("mondayIndex is Monday=0 .. Sunday=6", () => {
    assert.equal(mondayIndex(local(2026, 12, 7)), 0);
    assert.equal(mondayIndex(local(2026, 12, 13)), 6);
});

test("HH:MM helpers", () => {
    assert.ok(isValidHHMM("00:00"));
    assert.ok(isValidHHMM("23:59"));
    assert.ok(!isValidHHMM("24:00"));
    assert.ok(!isValidHHMM("7:00"));
    assert.equal(hhmmToMinutes("17:30"), 1050);
    assert.equal(minutesToHHMM(1050), "17:30");
    assert.equal(dateKey(local(2026, 1, 5, 23)), "2026-01-05");
});

test("seededRandom is stable per seed, in [0, 1), and varies by seed", () => {
    assert.equal(seededRandom("a@2026-12-03"), seededRandom("a@2026-12-03"));
    const values = new Set();
    for (let i = 0; i < 50; i++) {
        const v = seededRandom(`r1@2026-12-${i}`);
        assert.ok(v >= 0 && v < 1);
        values.add(v);
    }
    assert.ok(values.size > 45);
});

test("Spiral Abyss season starts on the 16th at 4am, not on the 1st", () => {
    // Early in the month -> still last month's season (the 1st is not a reset).
    assert.equal(abyssSeasonStart(local(2026, 12, 4, 12)), local(2026, 11, 16, 4).getTime());
    assert.equal(abyssSeasonStart(local(2026, 12, 1, 5)), local(2026, 11, 16, 4).getTime());
    // The 16th: before 4am is still the old season, from 4am the new one.
    assert.equal(abyssSeasonStart(local(2026, 12, 16, 3, 59)), local(2026, 11, 16, 4).getTime());
    assert.equal(abyssSeasonStart(local(2026, 12, 16, 4)), local(2026, 12, 16, 4).getTime());
    // Across the new year.
    assert.equal(abyssSeasonStart(local(2027, 1, 10)), local(2026, 12, 16, 4).getTime());
});

test("a game's own reset hour: 6am for Petit Planet, 4am otherwise", () => {
    assert.equal(resetHourOf({ id: "pp", resetHour: 6 }), 6);
    assert.equal(resetHourOf({ id: "gi" }), RESET_HOUR);
    assert.equal(resetHourOf({ id: "x", resetHour: 24 }), RESET_HOUR, "out of range falls back");
    assert.equal(resetHourOf(undefined), RESET_HOUR);
    const five = local(2026, 12, 2, 5);
    assert.equal(getReset("d", five), local(2026, 12, 3, 4).getTime(), "4am reset already passed");
    assert.equal(getReset("d", five, 6), local(2026, 12, 2, 6).getTime(), "6am reset still to come");
    assert.equal(currentReset("d", five, 6), local(2026, 12, 1, 6).getTime());
    assert.equal(getReset("w", local(2026, 12, 7, 5), 6), local(2026, 12, 7, 6).getTime(), "Monday 5am: weekly 6am reset is today");
});

test("6am resets stay on 6am across a DST change", () => {
    // US DST starts 2027-03-14.
    assert.deepEqual(resetsFromCurrent("d", 3, local(2027, 3, 13, 12), 6), [
        local(2027, 3, 13, 6).getTime(),
        local(2027, 3, 14, 6).getTime(),
        local(2027, 3, 15, 6).getTime(),
    ]);
});

test("gameDay with a later reset hour", () => {
    assert.equal(gameDay(local(2026, 12, 2, 5), 6).getDate(), 1);
    assert.equal(gameDay(local(2026, 12, 2, 5)).getDate(), 2);
});
