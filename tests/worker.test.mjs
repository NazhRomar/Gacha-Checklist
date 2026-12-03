import { test } from "node:test";
import assert from "node:assert/strict";
import {
    mergePushRecord, computeDue, markResolved, compactRecord, STALE_MS,
} from "../sync-worker/worker.js";

const NOW = Date.UTC(2026, 11, 3, 17, 0);
const MIN = 60000;
const sub = { endpoint: "https://push.example/abc", keys: { p256dh: "x", auth: "y" } };
const occ = (key, at, extra = {}) => ({ key, at, title: "Gacha Checklist", body: "Hi", onlyIfBehind: false, ...extra });

test("merge: needs a subscription from the body or the stored record", () => {
    assert.equal(mergePushRecord(null, { occurrences: [] }, NOW), null);
    const rec = mergePushRecord({ subscription: sub }, { occurrences: [] }, NOW);
    assert.equal(rec.subscription, sub);
    assert.equal(rec.version, 2);
});

test("merge: keeps the sent map, drops malformed occurrences", () => {
    const rec = mergePushRecord(
        { subscription: sub, sent: { "a@1": NOW - MIN, "old@1": NOW - 10 * 86400000 } },
        { occurrences: [occ("b@1", NOW + MIN), { key: 5, at: "x" }, null], dailyProgressPct: 40 },
        NOW,
    );
    assert.deepEqual(rec.occurrences.map(o => o.key), ["b@1"]);
    assert.deepEqual(Object.keys(rec.sent), ["a@1"], "very old sent keys are pruned");
    assert.equal(rec.dailyProgressPct, 40);
});

test("due: only past, unsent occurrences", () => {
    const rec = { occurrences: [occ("a@1", NOW - MIN), occ("b@1", NOW + MIN), occ("c@1", NOW - 2 * MIN)], sent: { "c@1": NOW - 2 * MIN }, dailyProgressPct: 0 };
    const due = computeDue(rec, NOW);
    assert.deepEqual(due.map(d => d.key), ["a@1"]);
    assert.equal(due[0].notification.body, "Hi");
    assert.equal(due[0].notification.tag, "a");
});

test("due: 'only if unfinished' is skipped (but resolved) when progress is fine", () => {
    const rec = { occurrences: [occ("n@1", NOW - MIN, { onlyIfBehind: true })], sent: {}, dailyProgressPct: 60 };
    const [item] = computeDue(rec, NOW);
    assert.equal(item.notification, null);
    rec.dailyProgressPct = 5;
    assert.ok(computeDue(rec, NOW)[0].notification);
});

test("due: stale occurrences are dropped silently", () => {
    const rec = { occurrences: [occ("s@1", NOW - STALE_MS - MIN)], sent: {}, dailyProgressPct: 0 };
    assert.equal(computeDue(rec, NOW)[0].notification, null);
});

test("markResolved + compactRecord: a sent occurrence never fires again", () => {
    const rec = { subscription: sub, occurrences: [occ("a@1", NOW - MIN), occ("b@1", NOW + MIN)], sent: {}, dailyProgressPct: 0 };
    for (const item of computeDue(rec, NOW)) markResolved(rec, item);
    compactRecord(rec, NOW);
    assert.deepEqual(rec.occurrences.map(o => o.key), ["b@1"]);
    assert.equal(computeDue(rec, NOW).length, 0);
    // The client re-sends the same list (refresh) - still nothing due.
    const refreshed = mergePushRecord(rec, { occurrences: [occ("a@1", NOW - MIN), occ("b@1", NOW + MIN)] }, NOW);
    assert.equal(computeDue(refreshed, NOW).length, 0);
});

test("legacy records still work", () => {
    const rec = mergePushRecord(null, {
        subscription: sub,
        prefs: { daily: true, weekly: false, monthly: false, nudges: true },
        resetAt: { daily: NOW - MIN, weekly: NOW - MIN },
        checkpoints: [{ time: "17:00", at: NOW - MIN }],
        dailyProgressPct: 0,
    }, NOW);
    const due = computeDue(rec, NOW);
    assert.deepEqual(due.map(d => d.kind), ["reset", "checkpoint"]);
    due.forEach(d => markResolved(rec, d));
    assert.equal(computeDue(rec, NOW).length, 0);
});
