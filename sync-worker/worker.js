// Tiny sync + push backend for the Gacha Checklist PWA.
//
// Stores one JSON blob per PIN in a Workers KV namespace for cross-device
// state sync. There is no account system - the PIN itself is the only
// thing gating read/write access to a slot, so treat it like a shared
// password and keep it long and random rather than "1234".
//
// Also stores one push-subscription record per device (independent of the
// sync PIN - a push subscription is inherently per-browser, so tying it to
// the shared sync identity would force "must set up sync to get
// reminders") and, on a cron schedule, sends Web Push notifications for
// due reset reminders and low-progress nudges.
//
// Routes:
//   GET    /state/:pin      -> the last-saved JSON blob for that pin, or `null`
//   PUT    /state/:pin      -> body becomes the new blob for that pin (must be JSON)
//   PUT    /push/:deviceId  -> upsert a push-subscription record
//   DELETE /push/:deviceId  -> remove a push-subscription record
//   POST   /push/:deviceId/test -> send that device a test notification now
//
// The notification text comes from ../lib/notify-text.js, shared with the
// app; `wrangler deploy` bundles it in.

import { resolveCheck } from "../lib/notify-text.js";

const ALLOWED_ORIGINS = [
    "https://nazhromar.github.io",
];

function isAllowedOrigin(origin) {
    if (!origin) return false;
    if (ALLOWED_ORIGINS.includes(origin)) return true;
    // Local dev servers (any port).
    return /^http:\/\/localhost(:\d+)?$/.test(origin);
}

function corsHeaders(origin) {
    if (!isAllowedOrigin(origin)) return {};
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
        "Vary": "Origin",
    };
}

const MAX_BODY_BYTES = 200 * 1024; // 200KB is generous for this app's state
const PIN_RE = /^[A-Za-z0-9_-]{6,64}$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export default {
    async fetch(request, env) {
        const origin = request.headers.get("Origin") || "";
        const cors = corsHeaders(origin);
        const url = new URL(request.url);

        if (request.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: cors });
        }

        const stateMatch = url.pathname.match(/^\/state\/([^/]+)$/);
        if (stateMatch) return handleState(request, env, cors, stateMatch[1]);

        const pushMatch = url.pathname.match(/^\/push\/([^/]+)$/);
        if (pushMatch) return handlePush(request, env, cors, pushMatch[1]);

        const testMatch = url.pathname.match(/^\/push\/([^/]+)\/test$/);
        if (testMatch) return handlePushTest(request, env, cors, testMatch[1]);

        return new Response("Not found", { status: 404, headers: cors });
    },

    async scheduled(event, env, ctx) {
        ctx.waitUntil(runScheduledPushes(env));
    },
};

async function handleState(request, env, cors, rawPin) {
    const pin = decodeURIComponent(rawPin);
    if (!PIN_RE.test(pin)) {
        return new Response("Pin must be 6-64 letters/numbers/-/_", { status: 400, headers: cors });
    }
    const key = `sync:${pin}`;

    if (request.method === "GET") {
        const value = await env.SYNC_KV.get(key);
        return new Response(value === null ? "null" : value, {
            status: 200,
            headers: { ...cors, "Content-Type": "application/json" },
        });
    }

    if (request.method === "PUT") {
        const body = await request.text();
        if (body.length > MAX_BODY_BYTES) {
            return new Response("Payload too large", { status: 413, headers: cors });
        }
        try {
            JSON.parse(body);
        } catch (e) {
            return new Response("Body must be valid JSON", { status: 400, headers: cors });
        }
        await env.SYNC_KV.put(key, body);
        return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { ...cors, "Content-Type": "application/json" },
        });
    }

    return new Response("Method not allowed", { status: 405, headers: cors });
}

// A push-subscription record: one per device, independent of any sync PIN.
//
// Current format (version 2): the client sends `occurrences` - every
// reminder due in the next ~2 weeks, as absolute timestamps it resolved from
// its own local time (the worker never does timezone math), each with a
// stable `key`. `sent` remembers which keys already went out, so a refresh
// (which re-sends the whole list) never re-fires one.
//
// Legacy format (before reminders were configurable): `prefs` + `resetAt` +
// `checkpoints`. Still handled so a browser running an older cached copy of
// the site keeps working until it updates.
async function handlePush(request, env, cors, rawDeviceId) {
    const deviceId = decodeURIComponent(rawDeviceId);
    if (!DEVICE_ID_RE.test(deviceId)) {
        return new Response("Invalid device id", { status: 400, headers: cors });
    }
    const key = `push:${deviceId}`;

    if (request.method === "PUT") {
        const body = await request.text();
        if (body.length > MAX_BODY_BYTES) {
            return new Response("Payload too large", { status: 413, headers: cors });
        }
        let incoming;
        try {
            incoming = JSON.parse(body);
        } catch (e) {
            return new Response("Body must be valid JSON", { status: 400, headers: cors });
        }

        const existingRaw = await env.SYNC_KV.get(key);
        const existing = existingRaw ? JSON.parse(existingRaw) : null;
        const record = mergePushRecord(existing, incoming, Date.now());
        if (!record) {
            return new Response("Missing subscription", { status: 400, headers: cors });
        }
        await env.SYNC_KV.put(key, JSON.stringify(record));
        return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { ...cors, "Content-Type": "application/json" },
        });
    }

    if (request.method === "DELETE") {
        await env.SYNC_KV.delete(key);
        return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { ...cors, "Content-Type": "application/json" },
        });
    }

    return new Response("Method not allowed", { status: 405, headers: cors });
}

export const TEST_NOTIFICATION = {
    title: "Test notification",
    body: "Notifications from Gacha Checklist are working.",
    tag: "test",
};

// Sends the stored subscription a notification straight away, so the
// Settings page can show that the whole path works.
async function handlePushTest(request, env, cors, rawDeviceId) {
    if (request.method !== "POST") {
        return new Response("Method not allowed", { status: 405, headers: cors });
    }
    const deviceId = decodeURIComponent(rawDeviceId);
    if (!DEVICE_ID_RE.test(deviceId)) {
        return new Response("Invalid device id", { status: 400, headers: cors });
    }
    const raw = await env.SYNC_KV.get(`push:${deviceId}`);
    const record = raw ? JSON.parse(raw) : null;
    if (!record || !record.subscription) {
        return new Response("No subscription for this device", { status: 404, headers: cors });
    }
    let status = 0;
    try {
        const res = await sendWebPush(record.subscription, TEST_NOTIFICATION, JSON.parse(env.VAPID_PRIVATE_KEY));
        status = res.status;
    } catch (e) {
        status = 0;
    }
    const ok = status >= 200 && status < 300;
    return new Response(JSON.stringify({ ok, status }), {
        status: ok ? 200 : 502,
        headers: { ...cors, "Content-Type": "application/json" },
    });
}

// --- Push records (pure helpers, exported for the tests in /tests) ---

// Below this daily-completion percentage, an "only if dailies unfinished"
// reminder fires. Keep in sync with NUDGE_THRESHOLD_PCT in lib/reminders.js.
export const NUDGE_THRESHOLD_PCT = 20;
const MAX_OCCURRENCES = 500;
// How long a sent key is remembered (the client only sends future ones, so
// this just needs to outlast clock skew between the client and the worker).
const SENT_KEEP_MS = 3 * 86400000;
// An occurrence this far past due (e.g. the worker was down) is dropped
// silently instead of arriving hours late.
export const STALE_MS = 2 * 3600000;

const RESET_MESSAGES = {
    daily: "Daily reset is here - commissions, resin, and dailies are ready.",
    weekly: "Weekly reset is here - trounce domains and weekly bosses are up.",
    monthly: "Monthly reset is here - monthly tasks are ready.",
};

function pruneSent(sent, now) {
    const out = {};
    for (const [k, at] of Object.entries(sent || {})) {
        if (typeof at === "number" && at >= now - SENT_KEEP_MS) out[k] = at;
    }
    return out;
}

const str = (v, max) => String(v ?? "").slice(0, max);

// Keeps only the fields lib/notify-text.js reads, each bounded.
function cleanCheck(c) {
    if (!c || typeof c !== "object" || typeof c.kind !== "string") return undefined;
    const out = { kind: str(c.kind, 20) };
    if (c.list !== undefined) out.list = str(c.list, 2);
    if (Array.isArray(c.games)) out.games = c.games.filter((g) => typeof g === "string").slice(0, 20).map((g) => g.slice(0, 20));
    if (c.cond !== undefined) out.cond = str(c.cond, 10);
    if (Number.isFinite(c.pct)) out.pct = c.pct;
    if (c.label !== undefined) out.label = str(c.label, 60);
    if (c.gid !== undefined) out.gid = str(c.gid, 20);
    if (c.id !== undefined) out.id = str(c.id, 100);
    if (c.name !== undefined) out.name = str(c.name, 100);
    return out;
}

// Combines what's stored with a PUT body. Returns null if there's no usable
// push subscription in either.
//
// Version 3 adds, from sites that name the games in reminders: `check` on
// each occurrence, plus the device's `progress` (per game, each list with
// when it stops counting) and the games' `names`. The text is then worked
// out when it's sent (computeDue). Older sites still send title/body and
// onlyIfBehind + dailyProgressPct, which keep working.
export function mergePushRecord(existing, incoming, now) {
    const subscription = incoming.subscription || existing?.subscription;
    if (!subscription || !subscription.endpoint) return null;

    if (Array.isArray(incoming.occurrences)) {
        const occurrences = incoming.occurrences
            .filter((o) => o && typeof o.key === "string" && Number.isFinite(o.at))
            .slice(0, MAX_OCCURRENCES)
            .map((o) => {
                const out = {
                    key: o.key.slice(0, 100),
                    at: o.at,
                    title: str(o.title || "Gacha Checklist", 100),
                    body: str(o.body, 300),
                    onlyIfBehind: !!o.onlyIfBehind,
                };
                const check = cleanCheck(o.check);
                if (check) out.check = check;
                return out;
            });
        const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
        return {
            version: 3,
            subscription,
            occurrences,
            sent: pruneSent(existing?.sent, now),
            dailyProgressPct: incoming.dailyProgressPct ?? existing?.dailyProgressPct ?? 0,
            progress: isObj(incoming.progress) ? incoming.progress : existing?.progress ?? null,
            names: isObj(incoming.names) ? incoming.names : existing?.names ?? null,
        };
    }

    // Legacy format. Match incoming checkpoints to existing ones by
    // time-of-day string so a refresh (new `at` for the next occurrence)
    // doesn't wipe out today's `sentFor` unless the timestamp changed.
    const checkpoints = (incoming.checkpoints || []).map((cp) => {
        const prev = existing?.checkpoints?.find((e) => e.time === cp.time);
        return { time: cp.time, at: cp.at, sentFor: prev && prev.at === cp.at ? prev.sentFor : null };
    });
    return {
        subscription,
        prefs: incoming.prefs || existing?.prefs || {},
        resetAt: incoming.resetAt || existing?.resetAt || {},
        sentFor: existing?.sentFor || {},
        checkpoints,
        dailyProgressPct: incoming.dailyProgressPct ?? existing?.dailyProgressPct ?? 0,
    };
}

// What's due for a record at `now`, WITHOUT changing it. Each item has a
// `notification` to send, or null when it should just be marked done
// (an "only if unfinished" reminder while progress is fine, or a stale one).
export function computeDue(record, now) {
    const behindNow = (record.dailyProgressPct ?? 100) < NUDGE_THRESHOLD_PCT;

    if (Array.isArray(record.occurrences)) {
        const sent = record.sent || {};
        return record.occurrences
            .filter((o) => o.at <= now && !(o.key in sent))
            .map((o) => {
                const tag = o.key.split("@")[0];
                let notification = null;
                if (now - o.at <= STALE_MS) {
                    if (o.check) {
                        // Judged as of when it was due, against the latest
                        // progress the site sent (which expires at each reset).
                        const n = resolveCheck(o.check, { progress: record.progress, names: record.names }, o.at);
                        if (n) notification = { title: n.title, body: n.body, tag, game: n.game };
                    } else if (!(o.onlyIfBehind && !behindNow)) {
                        notification = { title: o.title, body: o.body, tag };
                    }
                }
                return { kind: "occurrence", key: o.key, at: o.at, notification };
            });
    }

    const due = [];
    for (const type of ["daily", "weekly", "monthly"]) {
        const at = record.resetAt?.[type];
        if (record.prefs?.[type] && at && at <= now && record.sentFor?.[type] !== at) {
            due.push({ kind: "reset", type, at, notification: { title: "Gacha Checklist", body: RESET_MESSAGES[type], tag: `reset-${type}` } });
        }
    }
    if (record.prefs?.nudges && Array.isArray(record.checkpoints)) {
        record.checkpoints.forEach((cp, index) => {
            if (cp.at <= now && cp.sentFor !== cp.at) {
                due.push({
                    kind: "checkpoint",
                    index,
                    at: cp.at,
                    notification: behindNow
                        ? { title: "Gacha Checklist", body: "You still have unfinished dailies today.", tag: "nudge" }
                        : null,
                });
            }
        });
    }
    return due;
}

// Records that a due item was handled (sent, or skipped on purpose).
export function markResolved(record, item) {
    if (item.kind === "occurrence") {
        record.sent = { ...record.sent, [item.key]: item.at };
    } else if (item.kind === "reset") {
        record.sentFor = { ...record.sentFor, [item.type]: item.at };
    } else {
        record.checkpoints[item.index].sentFor = item.at;
    }
}

// Drops occurrences already handled and sent keys too old to matter.
export function compactRecord(record, now) {
    if (!Array.isArray(record.occurrences)) return record;
    record.sent = pruneSent(record.sent, now);
    record.occurrences = record.occurrences.filter((o) => !(o.key in record.sent));
    return record;
}

// --- Scheduled push sending ---

async function runScheduledPushes(env) {
    const vapidPrivateJwk = JSON.parse(env.VAPID_PRIVATE_KEY);
    const now = Date.now();
    let cursor;
    do {
        const list = await env.SYNC_KV.list({ prefix: "push:", cursor });
        for (const k of list.keys) {
            await processOneRecord(env, k.name, now, vapidPrivateJwk);
        }
        cursor = list.list_complete ? undefined : list.cursor;
    } while (cursor);
}

async function processOneRecord(env, key, now, vapidPrivateJwk) {
    const raw = await env.SYNC_KV.get(key);
    if (!raw) return;
    let record;
    try {
        record = JSON.parse(raw);
    } catch (e) {
        return;
    }

    // Figure out what's due WITHOUT mutating `record` yet - it only gets
    // marked after a confirmed send, so a transient failure (network blip,
    // push service hiccup) retries on the next tick instead of being
    // silently marked "sent" and lost forever.
    const due = computeDue(record, now);

    let changed = false;
    for (const item of due) {
        if (item.notification) {
            try {
                const res = await sendWebPush(record.subscription, item.notification, vapidPrivateJwk);
                if (res.status === 404 || res.status === 410) {
                    // Subscription is gone (revoked/uninstalled) - stop
                    // tracking it instead of retrying forever.
                    await env.SYNC_KV.delete(key);
                    return;
                }
                if (!res.ok) continue; // transient failure - leave sentFor unset, retry next tick
            } catch (e) {
                continue; // network error - leave sentFor unset, retry next tick
            }
        }
        // Either the send succeeded, or there was deliberately nothing to
        // send - either way this occurrence is resolved and shouldn't be
        // re-evaluated later.
        markResolved(record, item);
        changed = true;
    }

    if (changed) {
        await env.SYNC_KV.put(key, JSON.stringify(compactRecord(record, now)));
    }
}

// --- Web Push (RFC 8291 message encryption + RFC 8292 VAPID), implemented
// directly on Workers' native crypto.subtle - no npm dependency. The
// standard `web-push` package is Node-only; this worker has never had a
// dependency and third-party Workers-compatible alternatives can't be
// verified without directly testing them, so it's implemented by hand
// against the two RFCs instead. ---

function b64urlEncode(bytes) {
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(str) {
    const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function concatBytes(...parts) {
    const arrays = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
    const total = arrays.reduce((n, a) => n + a.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const a of arrays) {
        out.set(a, offset);
        offset += a.length;
    }
    return out;
}

const utf8 = (s) => new TextEncoder().encode(s);

async function hkdf(saltBytes, ikmBytes, infoBytes, lengthBytes) {
    const key = await crypto.subtle.importKey("raw", ikmBytes, "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: saltBytes, info: infoBytes },
        key,
        lengthBytes * 8
    );
    return new Uint8Array(bits);
}

async function buildVapidAuthHeader(endpoint, vapidPrivateJwk) {
    const origin = new URL(endpoint).origin;
    const header = { typ: "JWT", alg: "ES256" };
    const claims = {
        aud: origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: "mailto:push@gacha-checklist.app",
    };
    const signingInput = `${b64urlEncode(utf8(JSON.stringify(header)))}.${b64urlEncode(utf8(JSON.stringify(claims)))}`;

    const signKey = await crypto.subtle.importKey(
        "jwk", vapidPrivateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]
    );
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signKey, utf8(signingInput));
    const jwt = `${signingInput}.${b64urlEncode(new Uint8Array(signature))}`;

    const publicPoint = concatBytes([0x04], b64urlDecode(vapidPrivateJwk.x), b64urlDecode(vapidPrivateJwk.y));
    return `vapid t=${jwt}, k=${b64urlEncode(publicPoint)}`;
}

// Encrypts `payloadObj` per RFC 8291 and POSTs it to the subscriber's push
// service endpoint. Returns the raw fetch Response so the caller can check
// for a 404/410 (subscription gone).
async function sendWebPush(subscription, payloadObj, vapidPrivateJwk) {
    const uaPublicBytes = b64urlDecode(subscription.keys.p256dh);
    const authSecret = b64urlDecode(subscription.keys.auth);
    const plaintext = utf8(JSON.stringify(payloadObj));

    const asKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", asKeyPair.publicKey));

    const uaPublicKey = await crypto.subtle.importKey(
        "raw", uaPublicBytes, { name: "ECDH", namedCurve: "P-256" }, [], []
    );
    const ecdhSecret = new Uint8Array(
        await crypto.subtle.deriveBits({ name: "ECDH", public: uaPublicKey }, asKeyPair.privateKey, 256)
    );

    const keyInfo = concatBytes(utf8("WebPush: info"), [0x00], uaPublicBytes, asPublicBytes);
    const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const cek = await hkdf(salt, ikm, concatBytes(utf8("Content-Encoding: aes128gcm"), [0x00]), 16);
    const nonce = await hkdf(salt, ikm, concatBytes(utf8("Content-Encoding: nonce"), [0x00]), 12);

    const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
    // Delimiter 0x02 marks this as the only (and therefore last) record -
    // no extra padding needed for a payload this small.
    const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, concatBytes(plaintext, [0x02]))
    );

    const recordSize = new Uint8Array(4);
    new DataView(recordSize.buffer).setUint32(0, 4096, false);
    const body = concatBytes(salt, recordSize, [asPublicBytes.length], asPublicBytes, ciphertext);

    return fetch(subscription.endpoint, {
        method: "POST",
        headers: {
            "Content-Type": "application/octet-stream",
            "Content-Encoding": "aes128gcm",
            "TTL": "86400",
            "Authorization": await buildVapidAuthHeader(subscription.endpoint, vapidPrivateJwk),
        },
        body,
    });
}
