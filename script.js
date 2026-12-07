import { games as bundledGames } from './data.js';
import { getReset, currentReset, gameDay, mondayIndex, abyssSeasonStart, resetHourOf, RESET_HOUR, DAY_MS } from './lib/time.js';
import { dueResets, resetKey, legacyResetField } from './lib/resets.js';
import {
    defaultHiddenIds, taskCounts as taskCountsFor, dailyProgressPct as dailyProgressPctFor,
    toggleHidden, setListVisible, resetGameItems, listIds, taskLabel, TYPE_KEYS, progressByGame,
} from './lib/items.js';
import {
    migratePushCfg, buildOccurrences, validateReminder, describeReminder, customReminder,
    newReminderId, reminderList, gameHasList, usesDays, MAX_CUSTOM_REMINDERS, MAX_HOURS_BEFORE, DAY_NAMES,
} from './lib/reminders.js';
import { resolveCheck, listWords } from './lib/notify-text.js';
import { icon as svgIcon } from './lib/icons.js';
import { REMOTE_DATA_URL, gameDataProblem, sameGameData } from './lib/game-data.js';

// True inside the Android app (Capacitor), false on the website. The app
// bundles its files locally, so it skips the service worker, and it uses
// on-device notifications instead of Web Push (see "Native notifications").
const IS_NATIVE_APP = !!window.Capacitor?.isNativePlatform?.();

// --- Task list ---
// The website always uses its own data.js. The Android app starts with the
// last list it fetched from the website (or the one built into the APK), so
// startup never waits on the network, then checks the website for a newer
// one in the background - at launch and whenever the app comes back to the
// front, at most every 10 minutes. A newer list is applied straight away if
// it arrives in the first few seconds, otherwise the next time the app is
// reopened or switched back to. See lib/game-data.js for what makes a
// fetched list safe to use.
const GAME_DATA_KEY = "gacha_game_data";      // { text, fetchedAt }
const GAME_DATA_RELOAD_KEY = "gacha_game_data_reloaded";
const GAME_DATA_CHECK_EVERY = 10 * 60 * 1000;
const GAME_DATA_APPLY_NOW_WINDOW = 4000;

async function importGameData(text) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
    try {
        return await import(url);
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function loadSavedGameData() {
    let saved = null;
    try {
        saved = JSON.parse(localStorage.getItem(GAME_DATA_KEY));
    } catch (e) { /* treated as nothing saved */ }
    if (!saved || typeof saved.text !== "string") return bundledGames;
    try {
        const mod = await importGameData(saved.text);
        const problem = gameDataProblem(mod, bundledGames);
        if (!problem) return mod.games;
        console.warn("Saved task list can't be used:", problem);
    } catch (e) {
        console.warn("Saved task list failed to load:", e);
    }
    localStorage.removeItem(GAME_DATA_KEY);
    return bundledGames;
}

const games = IS_NATIVE_APP ? await loadSavedGameData() : bundledGames;

let gameDataCheckedAt = 0;
let gameDataPending = false;

// Reloads to pick up a newer list - but at most once a minute, so a list
// that somehow fails after the reload can't put the app in a reload loop.
function applyNewGameData() {
    const last = Number(sessionStorage.getItem(GAME_DATA_RELOAD_KEY)) || 0;
    if (Date.now() - last < 60000) return;
    sessionStorage.setItem(GAME_DATA_RELOAD_KEY, String(Date.now()));
    location.reload();
}

async function checkForNewGameData() {
    if (Date.now() - gameDataCheckedAt < GAME_DATA_CHECK_EVERY) return;
    gameDataCheckedAt = Date.now();
    try {
        const res = await fetch(REMOTE_DATA_URL, { cache: "no-store" });
        if (!res.ok) return;
        const text = await res.text();
        const mod = await importGameData(text);
        const problem = gameDataProblem(mod, bundledGames);
        if (problem) {
            console.warn("The website's task list can't be used:", problem);
            return;
        }
        if (sameGameData(mod.games, games)) return;
        localStorage.setItem(GAME_DATA_KEY, JSON.stringify({ text, fetchedAt: Date.now() }));
        gameDataPending = true;
        if (performance.now() < GAME_DATA_APPLY_NOW_WINDOW && document.visibilityState === "visible") applyNewGameData();
    } catch (e) {
        // Offline or the site is down: keep the list we have.
    }
}

if (IS_NATIVE_APP) {
    checkForNewGameData();
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        if (gameDataPending) applyNewGameData();
        else checkForNewGameData();
    });
}

// The offline/app status line lives on Settings > General, which is rebuilt
// on every render - so the latest text is kept here and re-rendered with it.
let swStatusHtml = `<span class="sw-dot sw-pending"></span>Checking offline mode&hellip;`;

function setSwStatus(html) {
    swStatusHtml = html;
    const el = document.getElementById("sw-status");
    if (el) el.innerHTML = html;
}

if (IS_NATIVE_APP) {
    setSwStatus(`<span class="sw-dot sw-active"></span>Android app &mdash; works offline`);
} else if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js").then(initSwStatus);
    });
} else {
    setSwStatus(`<span class="sw-dot sw-off"></span>Offline mode not supported`);
}

async function currentCacheVersion() {
    try {
        const keys = await caches.keys();
        const match = keys.find(k => k.startsWith("gacha-checklist-"));
        return match ? match.replace("gacha-checklist-", "") : "?";
    } catch (e) {
        return "?";
    }
}

async function initSwStatus() {
    const paint = async () => {
        const version = await currentCacheVersion();
        if (navigator.serviceWorker.controller) {
            setSwStatus(`<span class="sw-dot sw-active"></span>Offline ready (${version})`);
        } else {
            // Registered but not yet controlling this page (first-ever load).
            setSwStatus(`<span class="sw-dot sw-pending"></span>Offline mode starting&hellip; (${version})`);
        }
    };

    paint();

    // Fires once a new service worker takes over - i.e. an update finished
    // installing and activated. Since sw.js calls skipWaiting()+clients.claim(),
    // this happens automatically without the user doing anything.
    let refreshed = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (refreshed) return;
        refreshed = true;
        paint().then(async () => {
            const version = await currentCacheVersion();
            setSwStatus(`<span class="sw-dot sw-active"></span>Updated to ${version} &mdash; <a href="#" class="sw-reload-link" onclick="location.reload();return false;">reload to apply</a>`);
        });
    });
}

// Ask the browser to exempt this site's storage from automatic eviction.
// Supported on Chrome/Android/desktop; Safari has no such API, so this is a
// harmless no-op there (feature-detected, never throws).
if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist();
}

const STORAGE_KEY = "gacha_pwa_v1";

// Defaults for every field state can hold. Loading merges saved data OVER
// this, field by field, so a save from an older version of the app (missing
// newer fields) still ends up with valid defaults instead of `undefined` -
// no manual "if (!state.x) ..." patch needed per field going forward.
const DEFAULT_STATE = {
    checked: {},
    // Optional items are opt-in: a brand-new install starts with them all
    // hidden so the checklist isn't cluttered by default.
    hidden: defaultHiddenIds(games),
    menus: [],
    collapsed: [],
    hideMonthly: false,
    hideTimers: false,
    activeGame: null,
    activeType: "d",
    appTab: "checklist",
    // When each game's Daily/Weekly/Monthly list was last reset, keyed
    // "<gid>-<type>" (see lib/resets.js). lastD/lastW/lastM are the older
    // shared versions, still kept for the 4am games.
    lastResets: {},
    lastD: 0,
    lastW: 0,
    lastM: 0,
    lastAbyss: 0,
    lastTheater: 0,
    challengeEnabled: true,
    // Tracks the start time we last saw for each HSR/ZZZ challenge, keyed
    // by "<gid>-a-<type_name>" - used to notice when a new cycle begins and
    // clear that one checkbox, since there's no fixed reset cadence for
    // live-service content with no data.js entry.
    challengeStarts: {},
    gwEnabled: true,
    gwDays: [null, null, null, null, null, null, null],
    gwPoints: 0,
    // Fixed anchor: Monday 2026-11-02 04:00 local, matching the existing
    // Monday 4am weekly-reset boundary (verified: 69d15h out from the
    // reference date the requirement was written against).
    gwCycleEnd: new Date("2026-11-02T04:00:00").getTime(),
    up: null,
    upTs: 0,
    rs: null,
};

// The games that existed before state.seenGames was added.
const GAMES_BEFORE_SEEN = ["gi", "hi3", "hsr", "zzz"];

function normalizeState(merged) {
    // A game added since this checklist was last saved starts with its
    // optional items hidden, like a fresh install. A state that was never
    // saved already has every game's defaults in `hidden`.
    if (!Array.isArray(merged.seenGames)) {
        merged.seenGames = merged.upTs ? [...GAMES_BEFORE_SEEN] : games.map(g => g.id);
    }
    const newGames = games.filter(g => !merged.seenGames.includes(g.id));
    if (newGames.length) {
        merged.hidden = [...merged.hidden, ...defaultHiddenIds(newGames)];
        merged.seenGames = [...merged.seenGames, ...newGames.map(g => g.id)];
    }
    if (!merged.lastResets || typeof merged.lastResets !== "object") merged.lastResets = {};

    if (!Array.isArray(merged.gwDays) || merged.gwDays.length !== 7) {
        merged.gwDays = [...DEFAULT_STATE.gwDays];
    } else if (typeof merged.gwDays[0] === "boolean") {
        // Migrate from the old boolean-per-day model.
        merged.gwDays = merged.gwDays.map(v => v ? "done" : null);
    }
    return merged;
}

function loadState() {
    let saved = {};
    try {
        saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch (e) {
        saved = {};
    }
    return normalizeState({ ...DEFAULT_STATE, ...saved });
}

let state = loadState();

// --- Cross-device sync (optional, via a small user-hosted Cloudflare Worker) ---
// The worker URL + PIN are device config, not app data, so they live in their
// own localStorage key and never get pushed/pulled as part of `state` itself.
const SYNC_CFG_KEY = "gacha_sync_cfg";

function loadSyncCfg() {
    try {
        return JSON.parse(localStorage.getItem(SYNC_CFG_KEY)) || {};
    } catch (e) {
        return {};
    }
}

function saveSyncCfg(cfg) {
    localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
}

function syncEndpoint(cfg) {
    return `${cfg.workerUrl}/state/${encodeURIComponent(cfg.pin)}`;
}

let syncBusy = false;
let syncPushTimer = null;

// Like swStatusHtml: kept here because Settings > Sync re-renders often.
let syncStatusHtml = `<span class="sw-dot sw-off"></span>Sync off`;

function setSyncStatus(html) {
    syncStatusHtml = html;
    const el = document.getElementById("sync-status");
    if (el) el.innerHTML = html;
}

function renderSyncStatus() {
    const cfg = loadSyncCfg();
    if (!cfg.enabled || !cfg.workerUrl || !cfg.pin) {
        setSyncStatus(`<span class="sw-dot sw-off"></span>Sync off`);
        return;
    }
    if (syncBusy) {
        setSyncStatus(`<span class="sw-dot sw-pending"></span>Syncing&hellip;`);
        return;
    }
    if (cfg.lastError) {
        setSyncStatus(`<span class="sw-dot sw-off"></span>Sync error &mdash; ${cfg.lastError}`);
        return;
    }
    if (cfg.lastSyncedAt) {
        const secsAgo = Math.max(0, Math.round((Date.now() - cfg.lastSyncedAt) / 1000));
        const when = secsAgo < 5 ? "just now" : secsAgo < 60 ? `${secsAgo}s ago` : `${Math.round(secsAgo / 60)}m ago`;
        setSyncStatus(`<span class="sw-dot sw-active"></span>Synced ${when}`);
        return;
    }
    setSyncStatus(`<span class="sw-dot sw-pending"></span>Sync on &mdash; waiting for first sync`);
}

async function syncPush() {
    const cfg = loadSyncCfg();
    if (!cfg.enabled || !cfg.workerUrl || !cfg.pin) return;
    syncBusy = true;
    renderSyncStatus();
    try {
        const res = await fetch(syncEndpoint(cfg), {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(state),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        cfg.lastSyncedAt = Date.now();
        cfg.lastPushedTs = state.upTs || 0;
        cfg.lastError = null;
    } catch (e) {
        cfg.lastError = "couldn't reach worker";
    }
    saveSyncCfg(cfg);
    syncBusy = false;
    renderSyncStatus();
}

function scheduleSyncPush() {
    const cfg = loadSyncCfg();
    if (!cfg.enabled || !cfg.workerUrl || !cfg.pin) return;
    clearTimeout(syncPushTimer);
    syncPushTimer = setTimeout(syncPush, 2000);
}

async function syncPull() {
    const cfg = loadSyncCfg();
    if (!cfg.enabled || !cfg.workerUrl || !cfg.pin) return;
    syncBusy = true;
    renderSyncStatus();
    try {
        const res = await fetch(syncEndpoint(cfg));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const remote = await res.json();
        if (remote && (remote.upTs || 0) > (state.upTs || 0)) {
            state = normalizeState({ ...DEFAULT_STATE, ...remote });
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
            buildDashboard();
            // Progress may have changed on another device - keep nudges accurate.
            schedulePushProgressUpdate();
        }
        cfg.lastSyncedAt = Date.now();
        cfg.lastError = null;
    } catch (e) {
        cfg.lastError = "couldn't reach worker";
    }
    saveSyncCfg(cfg);
    syncBusy = false;
    renderSyncStatus();
}

// Same rule as PIN_RE in sync-worker/worker.js.
const SYNC_PIN_RE = /^[A-Za-z0-9_-]{6,64}$/;

function normalizeWorkerUrl(url) {
    return (url || "").trim().replace(/\/+$/, "");
}

function workerUrlError(url) {
    if (!url) return "Enter your Worker's URL.";
    if (!/^https?:\/\/[^\s/]+/i.test(url)) return "The Worker URL should start with https://";
    return null;
}

// Settings > Sync's form: reads what was typed (settingsDraft), validates,
// then turns sync on - replaces the old pair of prompt() dialogs.
window.saveSyncSettings = () => {
    const url = normalizeWorkerUrl(settingsDraft.workerUrl);
    const pin = (settingsDraft.pin || "").trim();
    const error = workerUrlError(url)
        || (SYNC_PIN_RE.test(pin) ? null : "The PIN needs 6+ characters: letters, numbers, - or _.");
    if (error) {
        showSettingsNotice(error, "error");
        return;
    }
    saveSyncCfg({ workerUrl: url, pin, enabled: true, lastSyncedAt: null, lastError: null });
    syncEditing = false;
    settingsDraft.pin = "";
    showSettingsNotice("Sync is on. Use the same Worker URL and PIN on your other devices.", "ok");
    syncTick();
};

window.editSyncSettings = () => {
    const cfg = loadSyncCfg();
    settingsDraft.workerUrl = cfg.workerUrl || "";
    settingsDraft.pin = cfg.pin || "";
    syncEditing = true;
    updateMenu();
};

window.cancelSyncEdit = () => {
    syncEditing = false;
    settingsDraft.pin = "";
    updateMenu();
};

window.toggleShowPin = () => {
    showPin = !showPin;
    updateMenu();
};

window.disableSync = () => {
    const cfg = loadSyncCfg();
    cfg.enabled = false;
    saveSyncCfg(cfg);
    syncEditing = false;
    renderSyncStatus();
    updateMenu();
};

window.syncNow = () => {
    syncTick();
};

// A push can fail (device was offline, worker unreachable) and nothing
// automatically retries it until the next edit reschedules one. Piggyback a
// retry on every pull tick instead, but only when there's actually something
// unpushed - otherwise every idle tick would burn into the free tier's daily
// write quota for no reason.
async function syncTick() {
    await syncPull();
    const cfg = loadSyncCfg();
    if (!cfg.enabled || !cfg.workerUrl || !cfg.pin) return;
    if (cfg.lastError || (state.upTs || 0) > (cfg.lastPushedTs || 0)) {
        await syncPush();
    }
}

function startSyncLoop() {
    renderSyncStatus();
    syncTick();
    setInterval(() => {
        if (document.visibilityState === "visible") syncTick();
    }, 20000);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") syncTick();
    });
    setInterval(renderSyncStatus, 5000);
}

// --- Notifications (reminders) ---
// The settings (lib/reminders.js) are per-device: one reset reminder each
// for daily/weekly/monthly, plus any number of custom reminders. Both
// platforms turn them into the same list of occurrences with
// buildOccurrences():
//   - Website: Web Push via the same Cloudflare Worker as Sync. The next
//     WEB_DAYS_AHEAD days of occurrences are sent to the Worker, which sends
//     each one when it's due (checking "only if unfinished" at that moment).
//     A push subscription is per-browser, so it gets its own random device
//     id rather than the shared Sync PIN, and works without Sync turned on.
//   - Android app: scheduled on the phone (see "Native notifications").
const PUSH_CFG_KEY = "gacha_push_cfg";
const WEB_DAYS_AHEAD = 14;
// Public VAPID key - safe to ship client-side (see sync-worker/README.md
// for how this pairs with the Worker's private half).
const VAPID_PUBLIC_KEY = "BFVO-gPPY_TAjY7CBfd_-ILyaSM2XkJswdn60yIGkjRO2FcvMvC_wW9CGoBoBwpccHZXbf1ixq9_Tx-pkfcjuuU";

// Always returns the current (v2) shape, migrating an older saved config
// in place the first time it's read.
function loadPushCfg() {
    let raw = {};
    try {
        raw = JSON.parse(localStorage.getItem(PUSH_CFG_KEY)) || {};
    } catch (e) {
        raw = {};
    }
    const cfg = migratePushCfg(raw);
    if (raw.version !== cfg.version) savePushCfg(cfg);
    return cfg;
}

function savePushCfg(cfg) {
    localStorage.setItem(PUSH_CFG_KEY, JSON.stringify(cfg));
}

function pushEndpoint(deviceId) {
    return `${loadSyncCfg().workerUrl}/push/${encodeURIComponent(deviceId)}`;
}

// Sums done/total across shown games' visible *daily* tasks. Only sent for
// a Worker that hasn't been updated yet (it checks "only if unfinished"
// reminders against this one number).
function dailyProgressPct() {
    return dailyProgressPctFor(games, state);
}

// The games reminders can cover: the ones shown on the checklist.
function reminderGames() {
    return games.filter(g => !state.hidden.includes(g.id));
}

function gameNames() {
    return Object.fromEntries(games.map(g => [g.id, { name: g.name, badge: g.badge }]));
}

// The games a reminder's game buttons offer: shown games, not turned off
// for notifications, that have the list it's about (or, for "Challenge
// ending", a Challenge tab).
function eligibleGames(r, cfg = loadPushCfg()) {
    const list = reminderList(r);
    return reminderGames().filter(g => !cfg.offGames.includes(g.id)
        && (list === null ? gameHasChallengeTab(g) : gameHasList(g, list)));
}

function addMonth(ms) {
    const d = new Date(ms);
    d.setMonth(d.getMonth() + 1);
    return d.getTime();
}

// Challenge tab seasons that haven't ended yet, for the "Challenge ending"
// reminder: [{ gid, id, name, endTime }], `id` being the checkbox's id.
// Spiral Abyss and Imaginarium Theater are on fixed dates, so this season
// and the next are both known; the rest come from the live calendar's
// cached dates (the current season only).
function challengeSeasons(now = Date.now()) {
    if (!state.challengeEnabled) return [];
    const out = [];
    const add = (gid, id, name, endTime) => {
        if (state.hidden.includes(gid) || state.hidden.includes(id)) return;
        if (Number.isFinite(endTime) && endTime > now) out.push({ gid, id, name, endTime });
    };
    const abyssEnd = addMonth(abyssSeasonStart(new Date(now)));
    const theaterEnd = getReset("m", new Date(now));
    [abyssEnd, addMonth(abyssEnd)].forEach(end => add("gi", `gi-a-${GI_ABYSS_IDX}`, "Spiral Abyss", end));
    [theaterEnd, addMonth(theaterEnd)].forEach(end => add("gi", `gi-a-${GI_THEATER_IDX}`, "Imaginarium Theater", end));

    const cache = loadBannerCache();
    GI_START_TRACKED.forEach(label => {
        const c = (cache.gi?.challenges || []).find(x => x.name === GI_ABYSS_API_NAMES[label]);
        if (c) add("gi", `gi-a-${GI.abyss.findIndex(t => t.label === label)}`, label, c.endTime);
    });
    ["hsr", "zzz"].forEach(gid => {
        (cache[gid]?.challenges || []).forEach(c => add(gid, `${gid}-a-${c.key}`, c.name, c.endTime));
    });
    return out;
}

// What reminders check against (see lib/notify-text.js): each shown game's
// progress per list, and which challenges are checked off - each until its
// current season ends, so last season's tick doesn't count for the next.
function progressSnapshot(now = new Date()) {
    const challenges = {};
    challengeSeasons(now.getTime())
        .sort((a, b) => a.endTime - b.endTime)
        .forEach(c => {
            if (state.checked[c.id] && !(c.id in challenges)) challenges[c.id] = c.endTime;
        });
    return { games: progressByGame(games, state, now), challenges };
}

// Opens the checklist on a game - where a tapped notification lands.
function openGameFromNotification(gid) {
    if (!games.some(g => g.id === gid) || state.hidden.includes(gid)) return;
    state.activeGame = gid;
    state.appTab = "checklist";
    window.save();
    buildDashboard();
}

if (!IS_NATIVE_APP && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
        if (e.data && e.data.type === "open-game") openGameFromNotification(e.data.game);
    });
}

let pushUpdateTimer = null;

// Sends this device's upcoming reminders to the Worker (website), or
// reschedules them on the phone (app).
async function pushSubscribeUpdate(overrides = {}) {
    if (IS_NATIVE_APP) return scheduleNativeNotifications();
    const cfg = loadPushCfg();
    if (!cfg.deviceId || !cfg.subscribed) return;
    const workerUrl = loadSyncCfg().workerUrl;
    if (!workerUrl) return;

    const now = new Date();
    const body = {
        occurrences: buildOccurrences(cfg, { now, days: WEB_DAYS_AHEAD, games: reminderGames(), challenges: challengeSeasons(now.getTime()) }),
        progress: progressSnapshot(now),
        names: gameNames(),
        dailyProgressPct: dailyProgressPct(),
        ...overrides,
    };
    try {
        await fetch(pushEndpoint(cfg.deviceId), {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
    } catch (e) {
        // Best-effort - the next refresh (app load, or the next save()) tries again.
    }
}

// Debounced the same way scheduleSyncPush() is - called from window.save()
// so the Worker's copy of each game's progress stays fresh while the app is
// actually open, without a request on every single checkbox click. (Each
// list's progress also says when it expires, so the Worker counts it as
// nothing done after that list resets, even if the site isn't reopened.)
function schedulePushProgressUpdate() {
    if (!loadPushCfg().subscribed) return;
    clearTimeout(pushUpdateTimer);
    pushUpdateTimer = setTimeout(pushSubscribeUpdate, 2000);
}

function urlBase64ToUint8Array(base64) {
    const bin = atob(base64.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

window.enablePushNotifications = async () => {
    if (IS_NATIVE_APP) return enableNativeNotifications();
    if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        showSettingsNotice("This browser doesn't support notifications. Try Chrome, Edge or Firefox, or the Android app.", "error");
        return;
    }

    // The website's notifications are sent by your Worker - reuse Sync's
    // URL, or take the one typed into the Notifications tab.
    const syncCfg = loadSyncCfg();
    let workerUrl = syncCfg.workerUrl;
    if (!workerUrl) {
        workerUrl = normalizeWorkerUrl(settingsDraft.workerUrl);
        const error = workerUrlError(workerUrl);
        if (error) {
            showSettingsNotice(error, "error");
            return;
        }
        saveSyncCfg({ ...syncCfg, workerUrl });
    }

    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
        showSettingsNotice(permission === "denied"
            ? "Notifications are blocked for this site. Allow them in your browser's site settings, then try again."
            : "Notifications weren't allowed.", "error");
        return;
    }

    let subscription;
    try {
        const registration = await navigator.serviceWorker.ready;
        subscription = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
    } catch (e) {
        showSettingsNotice("Couldn't set up notifications in this browser. Try reloading the page.", "error");
        return;
    }

    const cfg = loadPushCfg();
    cfg.deviceId = cfg.deviceId || crypto.randomUUID();
    cfg.subscribed = true;
    savePushCfg(cfg);

    await pushSubscribeUpdate({ subscription: subscription.toJSON() });
    showSettingsNotice("Notifications are on.", "ok");
};

window.disablePushNotifications = async () => {
    const cfg = loadPushCfg();
    if (IS_NATIVE_APP) {
        savePushCfg({ ...cfg, subscribed: false });
        await scheduleNativeNotifications(); // not subscribed -> just cancels everything pending
        updateMenu();
        return;
    }
    try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) await subscription.unsubscribe();
    } catch (e) {
        // Ignore - still clear local state and tell the Worker below.
    }
    const workerUrl = loadSyncCfg().workerUrl;
    if (cfg.deviceId && workerUrl) {
        try { await fetch(pushEndpoint(cfg.deviceId), { method: "DELETE" }); } catch (e) {}
    }
    savePushCfg({ ...cfg, subscribed: false });
    updateMenu();
};

// --- Reminder editing (Settings > Notifications) ---

// Applies `change(reminder)` to one reminder, refuses it (with a message)
// if the result isn't valid, then saves and reschedules.
function editReminder(id, change) {
    const cfg = loadPushCfg();
    const idx = cfg.reminders.findIndex(r => r.id === id);
    if (idx === -1) return;
    const next = { ...cfg.reminders[idx], skipGames: [...(cfg.reminders[idx].skipGames || [])] };
    change(next);
    const error = validateReminder(next, eligibleGames(next, cfg).map(g => g.id));
    if (error) {
        showSettingsNotice(error, "error");
        return;
    }
    cfg.reminders[idx] = next;
    savePushCfg(cfg);
    clearSettingsError();
    pushSubscribeUpdate();
    updateMenu();
}

window.toggleReminder = (id) => editReminder(id, r => { r.enabled = !r.enabled; });

window.setReminderField = (id, field, value) => editReminder(id, r => {
    if (field === "label") r.label = String(value).slice(0, 60);
    else if (field === "before" || field === "pct") r[field] = parseInt(value, 10);
    else r[field] = value;
});

window.toggleReminderGame = (id, gid) => editReminder(id, r => {
    r.skipGames = r.skipGames.includes(gid) ? r.skipGames.filter(g => g !== gid) : [...r.skipGames, gid];
});

// The per-game switches at the top of Settings > Notifications.
window.toggleNotifyGame = (gid) => {
    const cfg = loadPushCfg();
    cfg.offGames = cfg.offGames.includes(gid) ? cfg.offGames.filter(g => g !== gid) : [...cfg.offGames, gid];
    savePushCfg(cfg);
    clearSettingsError();
    pushSubscribeUpdate();
    updateMenu();
};

const TEST_TITLE = "Test notification";
const TEST_BODY = "Notifications from Gacha Checklist are working.";
const NATIVE_TEST_ID = 2000000000;

window.sendTestNotification = async () => {
    if (IS_NATIVE_APP) {
        try {
            // No `schedule`: shown straight away.
            await LocalNotifications.schedule({
                notifications: [{ id: NATIVE_TEST_ID, title: TEST_TITLE, body: TEST_BODY, channelId: NATIVE_CHANNEL_ID }],
            });
            showSettingsNotice("Test notification sent.", "ok");
        } catch (e) {
            showSettingsNotice("Couldn't show a notification. Check that notifications are allowed for Gacha Checklist in Android Settings.", "error");
        }
        return;
    }
    const cfg = loadPushCfg();
    if (!cfg.deviceId || !loadSyncCfg().workerUrl) {
        showSettingsNotice("There's no Worker set up for this browser. Turn notifications off and on again to add one.", "error");
        return;
    }
    try {
        const res = await fetch(`${pushEndpoint(cfg.deviceId)}/test`, { method: "POST" });
        if (res.ok) {
            showSettingsNotice("Test notification sent. It should arrive in a few seconds.", "ok");
        } else if (res.status === 404 && (await res.text()) === "Not found") {
            showSettingsNotice("Your Worker needs updating to send test notifications: run wrangler deploy in sync-worker/.", "error");
        } else if (res.status === 404) {
            showSettingsNotice("Your Worker doesn't know this browser yet. Turn notifications off and on again.", "error");
        } else {
            showSettingsNotice("Your Worker couldn't send it. Turn notifications off and on again, then try once more.", "error");
        }
    } catch (e) {
        showSettingsNotice("Couldn't reach your Worker.", "error");
    }
};

// Reset reminders: "reset" (at the 4am reset) or a set "HH:MM".
window.setResetReminderAt = (id, value) => editReminder(id, r => { r.at = value; });

window.toggleReminderDay = (id, day) => editReminder(id, r => {
    r.days = r.days.includes(day) ? r.days.filter(d => d !== day) : [...r.days, day].sort((a, b) => a - b);
});

window.addReminder = () => {
    const cfg = loadPushCfg();
    const custom = cfg.reminders.filter(r => r.kind === "custom");
    if (custom.length >= MAX_CUSTOM_REMINDERS) {
        showSettingsNotice(`You can have up to ${MAX_CUSTOM_REMINDERS} reminders.`, "error");
        return;
    }
    const reminder = customReminder(newReminderId(cfg.reminders));
    cfg.reminders.push(reminder);
    savePushCfg(cfg);
    clearSettingsError();
    expandedReminder = reminder.id;
    pushSubscribeUpdate();
    updateMenu();
};

window.deleteReminder = (id) => {
    const cfg = loadPushCfg();
    cfg.reminders = cfg.reminders.filter(r => r.id !== id || r.kind !== "custom");
    savePushCfg(cfg);
    clearSettingsError();
    if (expandedReminder === id) expandedReminder = null;
    pushSubscribeUpdate();
    updateMenu();
};

window.expandReminder = (id) => {
    expandedReminder = expandedReminder === id ? null : id;
    updateMenu();
};

// Called once per app load: the schedule is always built forward from
// "now", so refreshing it on each visit keeps it topped up.
function refreshPushSchedule() {
    if (loadPushCfg().subscribed) pushSubscribeUpdate();
}

// --- Native notifications (Android app only) ---
// Android's WebView has no Web Push, so inside the app reminders are
// scheduled on the phone itself with Capacitor's LocalNotifications
// plugin - same settings, no Worker involved.
//
// Notifications can't check progress at the moment they fire, so their text
// (and whether they're sent at all) is decided when they're scheduled - and
// the whole schedule is rebuilt whenever progress changes or a sync pulls in
// newer data. Progress made on another device only counts once this app
// has pulled it.
//
// If the app isn't opened for NATIVE_DAYS_AHEAD days, reminders run out
// until the next time it is.
const NATIVE_DAYS_AHEAD = 30;
const NATIVE_CHANNEL_ID = "reminders";

const LocalNotifications = IS_NATIVE_APP ? window.Capacitor.registerPlugin("LocalNotifications") : null;

if (IS_NATIVE_APP) {
    LocalNotifications.addListener("localNotificationActionPerformed", (action) => {
        openGameFromNotification(action && action.notification && action.notification.extra && action.notification.extra.game);
    });
}

async function enableNativeNotifications() {
    const perm = await LocalNotifications.requestPermissions();
    if (perm.display !== "granted") {
        showSettingsNotice("Notifications are turned off for Gacha Checklist. Turn them on in Android Settings › Apps › Gacha Checklist › Notifications, then try again.", "error");
        return;
    }
    await LocalNotifications.createChannel({
        id: NATIVE_CHANNEL_ID,
        name: "Reminders",
        description: "Reset reminders and your own reminders",
        importance: 4,
    });

    const cfg = loadPushCfg();
    cfg.subscribed = true;
    savePushCfg(cfg);

    await scheduleNativeNotifications();
    showSettingsNotice("Notifications are on.", "ok");
}

// Serialized so overlapping calls (a save + a sync pull) can't interleave
// their cancel/schedule steps and leave duplicates behind.
let nativeScheduleChain = Promise.resolve();

function scheduleNativeNotifications() {
    if (!IS_NATIVE_APP) return Promise.resolve();
    nativeScheduleChain = nativeScheduleChain.then(async () => {
        const { notifications: pending } = await LocalNotifications.getPending();
        if (pending.length) {
            await LocalNotifications.cancel({ notifications: pending.map(n => ({ id: n.id })) });
        }
        const cfg = loadPushCfg();
        if (!cfg.subscribed) return;
        // The text is worked out now, from current progress; for later days
        // each list counts as nothing done once it has reset. The schedule is
        // rebuilt whenever progress changes, so it stays right.
        const now = new Date();
        const ctx = { progress: progressSnapshot(now), names: gameNames() };
        const items = buildOccurrences(cfg, {
            now,
            days: NATIVE_DAYS_AHEAD,
            games: reminderGames(),
            challenges: challengeSeasons(now.getTime()),
        })
            .map(o => ({ at: o.at, n: resolveCheck(o.check, ctx, o.at) }))
            .filter(o => o.n);
        if (!items.length) return;
        // Android 14+ denies exact alarms by default, and asking for one makes
        // the plugin open the "Alarms & reminders" settings screen - on every
        // reschedule, i.e. every checkbox tick. So only use exact alarms if
        // they're already allowed; otherwise inexact (may fire a few minutes
        // late, fine for a reminder).
        const exact = (await LocalNotifications.checkExactNotificationSetting()).exact_alarm === "granted";
        await LocalNotifications.schedule({
            notifications: items.map((item, i) => ({
                id: i + 1,
                title: item.n.title,
                body: item.n.body,
                extra: { game: item.n.game || null },
                channelId: NATIVE_CHANNEL_ID,
                isExactNotification: exact,
                schedule: { at: new Date(item.at), allowWhileIdle: true },
            })),
        });
    }).catch((e) => console.error("Couldn't schedule notifications", e));
    return nativeScheduleChain;
}

// --- Live Banners (optional, via a public fan-maintained HoYoverse API) ---
// This is read-only reference info, not app data - it isn't tracked in
// `state` (no checked/hidden/reset logic applies) and isn't synced across
// devices, since it's the same for everyone. Cached separately in
// localStorage so switching to the tab feels instant after the first load,
// and so a transient network hiccup doesn't blank out otherwise-good data.
// This relies on an unofficial third-party API (not run by HoYoverse or us)
// - if it's ever down or changes shape, fetchBanners() falls back to
// whatever's cached, or an empty list rather than breaking the page.
const BANNER_ENDPOINTS = {
    gi: "https://api.ennead.cc/mihoyo/genshin/calendar",
    hsr: "https://api.ennead.cc/mihoyo/starrail/calendar",
    zzz: "https://api.ennead.cc/mihoyo/zenless/calendar",
};
const BANNER_TARGETS = [
    { gid: "gi", style: "gi-theme", name: "Genshin Impact" },
    { gid: "hsr", style: "hsr-theme", name: "Honkai: Star Rail" },
    { gid: "zzz", style: "zzz-theme", name: "Zenless Zone Zero" },
];
const BANNER_CACHE_KEY = "gacha_banners_cache";
const BANNER_CACHE_MAX_AGE = 15 * 60 * 1000;
// Bump this whenever normalizeBanners()/normalizeChallenges() change shape
// (e.g. the HSR type_name->mode-name mapping). Otherwise a device with
// data already cached under the old shape keeps showing it for up to 15
// more minutes after a code update goes live, since the cache is still
// "fresh" from the code's perspective - a version mismatch here forces an
// immediate re-fetch instead of waiting on that window to expire.
const BANNER_CACHE_VERSION = 7;

function loadBannerCache() {
    try {
        const cache = JSON.parse(localStorage.getItem(BANNER_CACHE_KEY)) || {};
        return cache.__v === BANNER_CACHE_VERSION ? cache : {};
    } catch (e) {
        return {};
    }
}

function saveBannerCache(cache) {
    try {
        cache.__v = BANNER_CACHE_VERSION;
        localStorage.setItem(BANNER_CACHE_KEY, JSON.stringify(cache));
    } catch (e) {
        // Ignore - worst case the next load just re-fetches.
    }
}

// Each game's API shapes banners differently (field names, rarity as a
// number vs a letter grade, no `name` at all for HSR) - this normalizes all
// three into the same {label, items, startTime, endTime, state} shape the
// renderer expects. Keeps both the currently-live banners and whatever
// phase comes next (HSR/ZZZ's API includes the next phase's real
// start/end ahead of time; GI's only posts one phase at a time), dropping
// only ones that have already fully ended.
function normalizeBanners(gameKey, raw) {
    const now = Date.now();
    const all = (raw.banners || [])
        .map(b => ({ ...b, start_time: b.start_time * 1000, end_time: b.end_time * 1000 }))
        .filter(b => now <= b.end_time);
    const state = (b) => b.start_time <= now ? "live" : "upcoming";

    if (gameKey === "gi") {
        return all.map(b => ({
            label: b.name,
            items: [...b.characters, ...b.weapons].map(x => ({ name: x.name, icon: x.icon, top: x.rarity === 5 })),
            startTime: b.start_time,
            endTime: b.end_time,
            state: state(b),
        }));
    }
    if (gameKey === "hsr") {
        const seen = { character: 0, weapon: 0 };
        return all.map(b => {
            const isChar = b.characters.length > 0;
            const kind = isChar ? "character" : "weapon";
            seen[kind]++;
            const base = isChar ? "Character Event Warp" : "Light Cone Event Warp";
            return {
                label: seen[kind] > 1 ? `${base} ${seen[kind]}` : base,
                items: [...b.characters, ...(b.light_cones || [])].map(x => ({ name: x.name, icon: x.icon, top: x.rarity === 5 })),
                startTime: b.start_time,
                endTime: b.end_time,
                state: state(b),
            };
        });
    }
    // zzz
    const zzzSeen = {};
    return all.map(b => {
        const isChar = b.banner_type.includes("CHARACTER");
        const isRerun = b.banner_type.includes("RETURN");
        const base = (isChar ? "Exclusive Channel" : "W-Engine Channel") + (isRerun ? " (Rerun)" : "");
        zzzSeen[base] = (zzzSeen[base] || 0) + 1;
        return {
            label: zzzSeen[base] > 1 ? `${base} ${zzzSeen[base]}` : base,
            items: [...(b.agents || []), ...(b.w_engines || [])].map(x => ({ name: x.name, icon: x.icon, top: x.rarity === "S" })),
            startTime: b.start_time,
            endTime: b.end_time,
            state: state(b),
        };
    });
}

// The same calendar response also lists ordinary limited-time events (side
// activities, login bonuses, etc.) with real start/end times - shown as
// cards in the Calendar tab. A couple of entries come back with
// start_time/end_time both 0 (looks like a data glitch on the API's end,
// not a real perpetual event) - dropped here.
function normalizeEvents(raw) {
    return (raw.events || [])
        .filter(e => e.end_time > 0)
        .map(e => ({
            name: e.name,
            startTime: e.start_time * 1000,
            endTime: e.end_time * 1000,
            imageUrl: e.image_url || "",
            specialReward: e.special_reward
                ? { name: e.special_reward.name, icon: e.special_reward.icon, amount: e.special_reward.amount }
                : null,
            rewards: (e.rewards || []).map(r => ({ name: r.name, icon: r.icon, amount: r.amount })),
        }));
}

// The same calendar response also lists live-service "challenges" (Spiral
// Abyss, Imaginarium Theater, Pure Fiction, Shiyu Defense, etc.) with real
// start/end times - used by the Abyss tab below so it doesn't have to guess
// reset cadences. Kept generic (name/startTime/endTime only) since the
// shape is consistent across all three games.
// Unlike GI/ZZZ, HSR's API returns the specific rotating title for each
// challenge (e.g. "Celestial Lupine") rather than the mode name - but
// `type_name` is a stable category that maps to a real mode name.
// Confirmed against the live game (2026-09): ChallengeTypeStory covers two
// simultaneous entries (Pure Fiction's two phases), so duplicates get
// numbered the same way repeated banners already are elsewhere.
const HSR_CHALLENGE_TYPE_NAMES = {
    ChallengeTypeBoss: "Apocalyptic Shadow",
    ChallengeTypePeak: "Anomaly Arbitration",
    ChallengeTypeChasm: "Memory of Chaos",
    ChallengeTypeStory: "Pure Fiction",
};

// GI's API files Stygian Onslaught under events (type ActTypeHardChallenge)
// rather than challenges, so it's pulled across from there.
const GI_EVENT_CHALLENGE_TYPES = ["ActTypeHardChallenge"];

function normalizeChallenges(gameKey, raw) {
    const seen = {};
    const keyCount = {};
    const list = [
        ...(raw.challenges || []),
        ...(gameKey === "gi" ? (raw.events || []).filter(e => GI_EVENT_CHALLENGE_TYPES.includes(e.type_name)) : []),
    ];
    return list.map(c => {
        let label = c.name;
        if (gameKey === "hsr") {
            const base = HSR_CHALLENGE_TYPE_NAMES[c.type_name] || c.name;
            seen[base] = (seen[base] || 0) + 1;
            label = seen[base] > 1 ? `${base} ${seen[base]}` : base;
        }
        // `type_name` (ZZZ's is already a stable slug like "deadly_assault")
        // is a durable identity across cycles, unlike the specific rotating
        // title - lets HSR/ZZZ challenges be checkable despite their name
        // changing every cycle. Duplicates (HSR's two Pure Fiction phases)
        // get their own suffixed key so they don't share one checkbox.
        const rawKey = c.type_name || c.name;
        keyCount[rawKey] = (keyCount[rawKey] || 0) + 1;
        const key = keyCount[rawKey] > 1 ? `${rawKey}-${keyCount[rawKey]}` : rawKey;
        return {
            name: label,
            key,
            startTime: c.start_time * 1000,
            endTime: c.end_time ? c.end_time * 1000 : null,
        };
    });
}

// HSR/ZZZ challenges have no fixed data.js entry to key a reset cadence
// off of (unlike GI's Abyss/Theater), so instead this notices when a
// challenge's own start time changes - meaning a new cycle began - and
// clears that specific checkbox then, rather than on any calendar cadence.
// GI's Stygian Onslaught works the same way: its periods follow the
// version schedule, not the calendar. Abyss and Theater have their own
// date-based checks (see the reset checks near the end of this file).
const GI_START_TRACKED = ["Stygian Onslaught"];

function reconcileChallengeChecks(gid, challenges) {
    let changed = false;
    challenges.forEach(c => {
        let key = `${gid}-a-${c.key}`;
        if (gid === "gi") {
            const label = GI_START_TRACKED.find(l => GI_ABYSS_API_NAMES[l] === c.name);
            if (!label) return;
            key = `gi-a-${games.find(g => g.id === "gi").abyss.findIndex(t => t.label === label)}`;
        }
        if (state.challengeStarts[key] !== c.startTime) {
            delete state.checked[key];
            state.challengeStarts[key] = c.startTime;
            changed = true;
        }
    });
    if (changed) window.save();
}

async function fetchBanners(gameKey, force = false) {
    const cache = loadBannerCache();
    const entry = cache[gameKey];
    if (!force && entry && Date.now() - entry.fetchedAt < BANNER_CACHE_MAX_AGE) {
        return entry;
    }
    try {
        const res = await fetch(BANNER_ENDPOINTS[gameKey]);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.json();
        const updated = { banners: normalizeBanners(gameKey, raw), challenges: normalizeChallenges(gameKey, raw), events: normalizeEvents(raw), fetchedAt: Date.now(), error: null };
        reconcileChallengeChecks(gameKey, updated.challenges);
        cache[gameKey] = updated;
        saveBannerCache(cache);
        return updated;
    } catch (e) {
        return entry || { banners: [], challenges: [], events: [], fetchedAt: 0, error: "load-failed" };
    }
}

// Looks up one challenge's live/upcoming/ended status from whatever's
// cached - never fetches itself, so it's cheap to call from a render path.
function getChallengeStatus(gid, apiName) {
    const entry = loadBannerCache()[gid];
    const c = entry && entry.challenges && entry.challenges.find(x => x.name === apiName);
    if (!c) return null;
    const now = Date.now();
    if (now < c.startTime) return { state: "upcoming", text: bannerCountdown(c.startTime) };
    if (!c.endTime || now <= c.endTime) return { state: "live", text: c.endTime ? bannerCountdown(c.endTime) : "Live now" };
    return { state: "ended", text: "Recently ended" };
}

// Icons for the "Starts in"/"Ends in"/etc. status pills (Lucide, see
// lib/icons.js). stroke is currentColor, so they take the pill's colour.
const STATUS_ICON_NAMES = { upcoming: "hourglass", live: "clock", ended: "circle-check" };

function statusIcon(state) {
    return svgIcon(STATUS_ICON_NAMES[state] || STATUS_ICON_NAMES.live, "status-icon");
}

function bannerCountdown(endTime) {
    const msLeft = Math.max(0, endTime - Date.now());
    const days = Math.floor(msLeft / 86400000);
    const hours = Math.floor((msLeft % 86400000) / 3600000);
    return days > 0 ? `${days}d ${hours}h` : `${hours}h`;
}

function renderBannerBlock(b) {
    const isUpcoming = b.state === "upcoming";
    const countdown = isUpcoming ? bannerCountdown(b.startTime) : bannerCountdown(b.endTime);

    return `
    <div class="banner-block ${isUpcoming ? "banner-block-upcoming" : ""}">
        <div class="banner-block-header">
            <span class="banner-block-label">${b.label}</span>
            <span class="banner-block-countdown">${statusIcon(isUpcoming ? "upcoming" : "live")}${countdown}</span>
        </div>
        <div class="banner-chars">
            ${b.items.map(it => `
                <div class="banner-char ${it.top ? "banner-char-top" : ""}">
                    <span class="banner-char-icon"><img src="${it.icon}" alt="${it.name}" loading="lazy"></span>
                    <span class="banner-char-name">${it.name}</span>
                </div>`).join("")}
        </div>
    </div>`;
}

function renderBannerCard(target, result) {
    let body;
    if (result.error) {
        body = `<div class="banner-empty">Couldn&rsquo;t load banners &mdash; try again later.</div>`;
    } else if (result.loading) {
        body = `<div class="banner-empty">Loading&hellip;</div>`;
    } else {
        const live = result.banners.filter(b => b.state !== "upcoming");
        const upcoming = result.banners.filter(b => b.state === "upcoming");
        body = live.length > 0
            ? `<div class="banner-blocks">${live.map(renderBannerBlock).join("")}</div>`
            : `<div class="banner-empty">No active banners right now.</div>`;
        if (upcoming.length > 0) {
            body += `
            <div class="banner-section-label">Upcoming</div>
            <div class="banner-blocks">${upcoming.map(renderBannerBlock).join("")}</div>`;
        }
    }

    return `
    <div class="banner-game-card ${target.style}">
        <div class="game-header">
            <h2 class="game-title">${target.name}</h2>
        </div>
        <div class="banner-card-body">${body}</div>
    </div>`;
}

// Banners follows the same single-active-game model as the checklist - the
// sidebar pills are the only game switcher needed, so this only ever shows
// the currently selected game instead of every game stacked at once.
async function renderBannersView() {
    const el = document.getElementById("banners-view");
    if (!el) return;

    const target = BANNER_TARGETS.find(t => t.gid === state.activeGame);
    if (!target) {
        el.innerHTML = `<div class="banner-empty">No banner data available for this game.</div>`;
        return;
    }

    const cache = loadBannerCache();
    el.innerHTML = renderBannerCard(target, cache[target.gid] || { loading: true });

    const result = await fetchBanners(target.gid);
    // The user may have switched games, or back to the checklist tab,
    // while this was in flight - only repaint if still relevant.
    if (state.appTab === "banners" && state.activeGame === target.gid) {
        el.innerHTML = renderBannerCard(target, result);
    }
}

const calendarDate = (ts) => new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// --- Calendar tab: a week timeline ---
// Week 1 starts today (local midnight) and each event is a bar from its
// start to its end, clipped at the edges of the visible weeks. The track
// is wider than a phone screen, so it scrolls sideways; each bar's text
// sticks to the left edge while scrolling so a long bar stays readable.
const CALENDAR_MAX_WEEKS = 6;
const CALENDAR_MIN_WEEKS = 2;

// Rewards beyond what fits on the bar's single row are hidden by the
// row's own overflow (see .cal-rewards), so this is only a sanity cap.
const CALENDAR_REWARD_CAP = 8;

function calendarRange(events) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const startMs = start.getTime();
    const lastEnd = Math.max(startMs, ...events.map(e => e.endTime));
    const weeks = Math.min(CALENDAR_MAX_WEEKS, Math.max(CALENDAR_MIN_WEEKS, Math.ceil((lastEnd - startMs) / WEEK_MS)));
    // Weeks are built by date (not by adding WEEK_MS) so a DST change
    // inside the range doesn't shift later weeks by an hour.
    const weekStarts = Array.from({ length: weeks + 1 }, (_, i) => {
        const d = new Date(start);
        d.setDate(d.getDate() + i * 7);
        return d.getTime();
    });
    return { start: startMs, end: weekStarts[weeks], weeks, weekStarts };
}

// Position within the range as a percentage, clamped to its edges.
function calendarPct(range, ts) {
    const pct = ((ts - range.start) / (range.end - range.start)) * 100;
    return Math.min(100, Math.max(0, pct));
}

function calendarEventStatus(e) {
    const now = Date.now();
    if (now < e.startTime) return { state: "upcoming", text: `Starts in ${bannerCountdown(e.startTime)}` };
    return { state: "live", text: `${bannerCountdown(e.endTime)} left` };
}

// Both banners and events become the same "entry" shape for the bars:
// a title, an optional tag (the banner's name), left-side art (an event's
// image as a silhouette, or a banner's featured portraits) and a row of
// icons on the right (an event's rewards, or a banner's other rate-ups).
function calendarEntryFromEvent(e) {
    return {
        kind: "event",
        name: e.name,
        startTime: e.startTime,
        endTime: e.endTime,
        imageUrl: e.imageUrl,
        portraits: [],
        icons: [...(e.specialReward ? [e.specialReward] : []), ...(e.rewards || [])],
        iconsLabel: "Rewards",
    };
}

function calendarEntryFromBanner(b) {
    const featured = b.items.filter(x => x.top);
    return {
        kind: "banner",
        name: featured.map(x => x.name).join(" / ") || b.label,
        tag: featured.length ? b.label : "",
        startTime: b.startTime,
        endTime: b.endTime,
        imageUrl: "",
        portraits: featured.slice(0, 3),
        icons: b.items.filter(x => !x.top),
        iconsLabel: "Also featured",
    };
}

function renderCalendarIcons(entry) {
    const items = entry.icons.slice(0, CALENDAR_REWARD_CAP);
    if (!items.length) return "";
    const chips = items.map(r => {
        const label = escapeHtml(`${r.name}${r.amount ? ` x${r.amount}` : ""}`);
        return `<li class="cal-reward" title="${label}">
            <img src="${escapeHtml(r.icon)}" alt="${label}" loading="lazy">
            ${r.amount ? `<span class="cal-reward-amount" aria-hidden="true">${r.amount}</span>` : ""}
        </li>`;
    }).join("");
    return `<ul class="cal-rewards" aria-label="${entry.iconsLabel}">${chips}</ul>`;
}

function renderCalendarPortraits(entry) {
    if (!entry.portraits.length) return "";
    const faces = entry.portraits.map(p =>
        `<img class="cal-portrait" src="${escapeHtml(p.icon)}" alt="" loading="lazy">`).join("");
    return `<span class="cal-portraits" aria-hidden="true">${faces}</span>`;
}

function renderCalendarBar(entry, range) {
    const status = calendarEventStatus(entry);
    const left = calendarPct(range, entry.startTime);
    const right = calendarPct(range, entry.endTime);
    const classes = [
        "cal-bar",
        `cal-bar-${entry.kind}`,
        `cal-bar-${status.state}`,
        entry.startTime < range.start ? "cal-bar-cont-left" : "",
        entry.endTime > range.end ? "cal-bar-cont-right" : "",
    ].filter(Boolean).join(" ");
    const art = entry.imageUrl
        ? `<span class="cal-bar-art" aria-hidden="true" style="background-image: url('${escapeHtml(entry.imageUrl)}')"></span>`
        : "";

    return `
    <li class="cal-row">
        <div class="${classes}" style="--from: ${left}%; --to: ${right}%">
            ${art}
            <div class="cal-bar-lead">
                ${renderCalendarPortraits(entry)}
                <div class="cal-bar-text">
                    <h3 class="cal-bar-name">${escapeHtml(entry.name)}</h3>
                    <span class="cal-bar-meta">
                        ${entry.tag ? `<span class="cal-bar-tag">${escapeHtml(entry.tag)}</span>` : ""}
                        ${statusIcon(status.state)}
                        <span>${status.text}</span>
                        <span class="cal-bar-dates">${calendarDate(entry.startTime)} &ndash; ${calendarDate(entry.endTime)}</span>
                    </span>
                </div>
            </div>
            ${renderCalendarIcons(entry)}
        </div>
    </li>`;
}

function renderCalendarTimeline(result) {
    const byDate = (a, b) => a.startTime - b.startTime || a.endTime - b.endTime;
    // Banners first (they're what most people check the calendar for),
    // then events, each in date order.
    const entries = [
        ...(result.banners || []).map(calendarEntryFromBanner).sort(byDate),
        ...(result.events || []).map(calendarEntryFromEvent).sort(byDate),
    ];
    const range = calendarRange(entries);
    const now = Date.now();
    const visible = entries.filter(e => e.endTime > now && e.startTime < range.end);
    if (!visible.length) return `<div class="banner-empty">Nothing on in the next few weeks.</div>`;

    const short = (ts) => new Date(ts).toLocaleDateString("en-US", { month: "numeric", day: "numeric" });
    const weekHeads = range.weekStarts.slice(0, range.weeks).map((ws, i) => {
        const lastDay = range.weekStarts[i + 1] - DAY_MS;
        return `<li class="cal-week ${i === 0 ? "cal-week-current" : ""}">
            <span class="cal-week-name">Week ${i + 1}</span>
            <span class="cal-week-dates">${short(ws)} &ndash; ${short(lastDay)}</span>
        </li>`;
    }).join("");
    const todayLabel = new Date(now).toLocaleDateString("en-US", { weekday: "short", month: "numeric", day: "numeric" });

    return `
    <div class="cal-scroll">
        <div class="cal-track" style="--weeks: ${range.weeks}">
            <ol class="cal-weeks" aria-label="Weeks">${weekHeads}</ol>
            <div class="cal-today" style="--at: ${calendarPct(range, now)}%" aria-hidden="true">
                <span class="cal-today-label">Today ${todayLabel}</span>
            </div>
            <div class="cal-lanes">
                <div class="cal-gridlines" aria-hidden="true">${"<span></span>".repeat(range.weeks)}</div>
                <ol class="cal-rows" aria-label="Banners and events">${visible.map(e => renderCalendarBar(e, range)).join("")}</ol>
            </div>
        </div>
    </div>`;
}

function renderCalendarCard(target, result) {
    let body;
    if (result.error) {
        body = `<div class="banner-empty">Couldn&rsquo;t load calendar &mdash; try again later.</div>`;
    } else if (result.loading) {
        body = `<div class="banner-empty">Loading&hellip;</div>`;
    } else if (!(result.events || []).length && !(result.banners || []).length) {
        body = `<div class="banner-empty">Nothing on right now.</div>`;
    } else {
        body = renderCalendarTimeline(result);
    }

    return `
    <div class="banner-game-card ${target.style}">
        <div class="game-header">
            <h2 class="game-title">${target.name}</h2>
        </div>
        <div class="banner-card-body cal-body">${body}</div>
    </div>`;
}

async function renderCalendarView() {
    const el = document.getElementById("calendar-view");
    if (!el) return;

    const target = BANNER_TARGETS.find(t => t.gid === state.activeGame);
    if (!target) {
        el.innerHTML = `<div class="banner-empty">No calendar data available for this game.</div>`;
        return;
    }

    const cache = loadBannerCache();
    el.innerHTML = renderCalendarCard(target, cache[target.gid] || { loading: true });

    const result = await fetchBanners(target.gid);
    if (state.appTab === "calendar" && state.activeGame === target.gid) {
        el.innerHTML = renderCalendarCard(target, result);
    }
}

window.setAppTab = (tab) => {
    state.appTab = tab;
    window.save();
    buildDashboard();
    if (tab === "banners") renderBannersView();
    if (tab === "calendar") renderCalendarView();
};

const TYPE_LABELS = { d: "Daily", w: "Weekly", m: "Monthly", a: "Challenge" };
const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const WEEK_MS = 604800000;
const CYCLE_WEEKS = 12;

const GI = games.find(g => g.id === "gi");
const GI_COMMISSIONS_IDX = GI.daily.findIndex(t => (typeof t === "string" ? t : t.label) === "Commissions");
const GI_RESIN_IDX = GI.daily.findIndex(t => (typeof t === "string" ? t : t.label) === "Resin");
const GI_ABYSS_IDX = GI.abyss.findIndex(t => (typeof t === "string" ? t : t.label) === "Spiral Abyss");
const GI_THEATER_IDX = GI.abyss.findIndex(t => (typeof t === "string" ? t : t.label) === "Imaginarium Theater");

// The live calendar API calls Spiral Abyss "Abyssal Moon Spire" internally;
// the other names match ours already.
const GI_ABYSS_API_NAMES = {
    "Spiral Abyss": "Abyssal Moon Spire",
    "Imaginarium Theater": "Imaginarium Theater",
    "Stygian Onslaught": "Stygian Onslaught",
};

// Games with a live-service "Challenge" tab. GI's challenges (Spiral Abyss,
// Imaginarium Theater, Stygian Onslaught) are fixed mode names, so they're
// real checklist items in data.js with their own checked/hidden state.
// HSR and ZZZ's endgame challenges rotate their specific name every cycle
// (e.g. "Celestial Lupine" this cycle, something else next), so there's no
// stable label to hardcode - those render read-only, straight from
// whatever the live calendar API currently says, same as Banners.
const CHALLENGE_GAMES = ["gi", "hsr", "zzz"];

function gameHasChallengeTab(g) {
    return CHALLENGE_GAMES.includes(g.id);
}

function challengePill(status) {
    if (!status) return "";
    return `<span class="challenge-pill challenge-pill-${status.state}">${statusIcon(status.state)}${status.text}</span>`;
}

function renderChallengeRow(label, status, checkId) {
    const pill = challengePill(status);
    if (!checkId) {
        return `<div class="checklist-wrapper">
            <div class="checklist-main" style="cursor: default;">
                <span class="task-label">${label}</span>
            </div>
            ${pill}
        </div>`;
    }
    const checked = !!state.checked[checkId];
    return `<div class="checklist-wrapper">
        <div class="checklist-main" onclick="toggleTask('${checkId}', false, 0)">
            <input type="checkbox" class="form-check-input" ${checked ? "checked" : ""} onclick="event.stopPropagation(); toggleTask('${checkId}', false, 0)">
            <span class="task-label ${checked ? "strikethrough" : ""}">${label}</span>
        </div>
        ${pill}
    </div>`;
}

function renderChallengeColumn(g) {
    if (g.id === "gi") {
        const visibleIdxs = g.abyss.map((_, i) => i).filter(i => !state.hidden.includes(`${g.id}-a-${i}`));
        if (visibleIdxs.length === 0) return "";
        return visibleIdxs.map(i => {
            const t = g.abyss[i];
            const apiName = GI_ABYSS_API_NAMES[t.label];
            const status = apiName ? getChallengeStatus(g.id, apiName) : null;
            return renderChallengeRow(t.label, status, `${g.id}-a-${i}`);
        }).join("");
    }

    // HSR/ZZZ: sourced straight from whatever's currently live, but still
    // checkable - reconcileChallengeChecks() (run whenever fresh data comes
    // in) clears each one's checkbox as soon as its cycle actually changes.
    const entry = loadBannerCache()[g.id];
    const challenges = (entry && entry.challenges) || [];
    if (challenges.length === 0) {
        return `<div class="banner-empty">No active challenges right now.</div>`;
    }
    return challenges.map(c => renderChallengeRow(c.name, getChallengeStatus(g.id, c.name), `${g.id}-a-${c.key}`)).join("");
}

// ZZZ's standalone "Login" task and the "Login" entry inside Errands' sub-
// list refer to the same real-life action, so their checkboxes are kept
// mirrored in toggleTask() below rather than tracked as two separate tasks.
const ZZZ = games.find(g => g.id === "zzz");
const ZZZ_LOGIN_IDX = ZZZ.daily.findIndex(t => (typeof t === "string" ? t : t.label) === "Login");
const ZZZ_LOGIN_ID = `zzz-d-${ZZZ_LOGIN_IDX}`;
const ZZZ_ERRANDS_IDX = ZZZ.daily.findIndex(t => typeof t === "object" && t.label === "Errands");
const ZZZ_ERRANDS_ID = `zzz-d-${ZZZ_ERRANDS_IDX}`;
const ZZZ_ERRANDS_TASK = ZZZ.daily[ZZZ_ERRANDS_IDX];
const ZZZ_ERRANDS_LOGIN_SUB_IDX = ZZZ_ERRANDS_TASK.sub.findIndex(s => s === "Login");
const ZZZ_ERRANDS_LOGIN_ID = `${ZZZ_ERRANDS_ID}-s-${ZZZ_ERRANDS_LOGIN_SUB_IDX}`;

const emptyWeek = () => [null, null, null, null, null, null, null];

// Note: "today" for the weekly streak is gameDay() (lib/time.js), not the
// calendar date - between midnight and 4am the game day hasn't reset yet, so
// the calendar date would briefly inherit yesterday's commissions/resin.

// Transient (not persisted) weekly-progress edit session, entered from
// Settings. A draft copy is edited in place and only written back to
// `state` on Save; Cancel just throws it away.
let gwEditing = false;
let gwDraft = null;

// Settings page UI state - kept outside updateMenu() so it survives the
// innerHTML rebuild that happens on every re-render. Not synced.
let settingsTab = "general";
let itemsGame = null;            // which game Settings > Items is showing
let expandedReminder = null;     // which reminder's editor is open
let syncEditing = false;         // Sync form open while sync is already on
let showPin = false;
// What's been typed into Settings text fields but not saved yet. Inputs
// write here on every keystroke, so a re-render never loses typing.
const settingsDraft = { workerUrl: "", pin: "" };
// A one-off message shown at the top of the current Settings tab
// (replaces the old alert() dialogs). { text, kind: "ok" | "error" }
let settingsNotice = null;
let settingsNoticeTimer = null;

function runWeeklyStreakCycleCheck() {
    let didReset = false;
    while (Date.now() >= state.gwCycleEnd) {
        state.gwPoints = 0;
        state.gwDays = emptyWeek();
        state.gwCycleEnd += CYCLE_WEEKS * WEEK_MS;
        didReset = true;
    }
    if (didReset) window.save(true);
}

// --- Save & Global Functions ---
window.save = (isReset = false) => {
    state.up = new Date().toLocaleString();
    state.upTs = Date.now();
    if (isReset) state.rs = new Date().toLocaleString();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    // These live on the Settings page now, so they only exist in the DOM
    // while that tab is active - the next render there picks up the fresh
    // state.up/state.rs anyway, this is just to update it live if already open.
    const updatedEl = document.getElementById("last-updated");
    const resetEl = document.getElementById("last-reset");
    if (updatedEl) updatedEl.innerText = state.up || "-";
    if (resetEl) resetEl.innerText = state.rs || "-";
    scheduleSyncPush();
    schedulePushProgressUpdate();
};

const GW_CYCLE_STATES = ["done", "missed", null];

window.startWeeklyProgressEdit = () => {
    gwEditing = true;
    gwDraft = [...state.gwDays];
    // The editor lives inside Genshin's checklist card, not the Settings
    // page it's launched from - jump there so it's actually visible.
    state.appTab = "checklist";
    state.activeGame = "gi";
    buildDashboard();
};

window.cycleWeeklyDay = (i) => {
    const cur = GW_CYCLE_STATES.indexOf(gwDraft[i]);
    gwDraft[i] = GW_CYCLE_STATES[(cur + 1) % GW_CYCLE_STATES.length];
    buildDashboard();
};

window.saveWeeklyProgressEdit = () => {
    state.gwDays = gwDraft;
    gwEditing = false;
    gwDraft = null;
    window.save();
    buildDashboard();
};

window.cancelWeeklyProgressEdit = () => {
    gwEditing = false;
    gwDraft = null;
    buildDashboard();
};

const GW_MAX_POINTS = 8;

// The − / + stepper on Settings > General (was a prompt()).
window.stepRewardPoints = (delta) => {
    state.gwPoints = Math.min(GW_MAX_POINTS, Math.max(0, state.gwPoints + delta));
    window.save();
    buildDashboard();
};

function applyGlobalVisibility() {
    const onChecklist = state.appTab === "checklist";
    const onBanners = state.appTab === "banners";
    const onCalendar = state.appTab === "calendar";
    const onSettings = state.appTab === "settings";

    document.getElementById("nav-checklist").classList.toggle("active", onChecklist);
    document.getElementById("nav-banners").classList.toggle("active", onBanners);
    document.getElementById("nav-calendar").classList.toggle("active", onCalendar);
    document.getElementById("nav-settings").classList.toggle("active", onSettings);

    // The game switcher in the sidebar drives whichever view is active -
    // Checklist, Banners and Calendar each show only the selected game, so
    // it stays visible for all three. Settings isn't game-specific, so it's
    // hidden there.
    document.getElementById("quick-nav").classList.toggle("d-none", onSettings);
    // Reset timers: the phone strip shows on the Checklist only; the
    // desktop sidebar's block on every tab (CSS shows one or the other).
    document.getElementById("sub-nav").classList.toggle("d-none", state.hideTimers || !onChecklist);
    document.getElementById("sidebar-timers").classList.toggle("d-none", state.hideTimers);
    document.getElementById("main-dashboard").classList.toggle("d-none", !onChecklist);
    document.getElementById("banners-view").classList.toggle("d-none", !onBanners);
    document.getElementById("calendar-view").classList.toggle("d-none", !onCalendar);
    document.getElementById("settings-view").classList.toggle("d-none", !onSettings);
}

function taskCounts(g) {
    return taskCountsFor(g, state);
}

window.toggleCollapse = (gid) => {
    state.collapsed = state.collapsed.includes(gid) ? state.collapsed.filter(c => c !== gid) : [...state.collapsed, gid];
    window.save();
    buildDashboard();
};

window.setActiveGame = (gid) => {
    state.activeGame = gid;
    window.save();
    buildDashboard();
    if (state.appTab === "banners") renderBannersView();
    if (state.appTab === "calendar") renderCalendarView();
};

window.setActiveType = (type) => {
    state.activeType = type;
    window.save();
    buildDashboard();
};

function renderWeeklyStreak() {
    if (!state.gwEnabled) return "";

    if (gwEditing) return renderWeeklyStreakEditor();

    const todayIdx = mondayIndex(gameDay());
    // Today's pip completes live as soon as both tasks are checked, without
    // waiting for the next daily reset to permanently commit it into gwDays.
    const todayDoneLive = state.gwDays[todayIdx] !== "done"
        && !!state.checked[`gi-d-${GI_COMMISSIONS_IDX}`]
        && !!state.checked[`gi-d-${GI_RESIN_IDX}`];

    const completedCount = state.gwDays.filter(v => v === "done").length + (todayDoneLive ? 1 : 0);

    // How many days (today included, if not already locked in) are still
    // undecided between now and the week's end — i.e. still capable of
    // swinging the 5/7 target either way.
    let remainingUndecided = 0;
    for (let i = todayIdx; i < 7; i++) {
        if (i === todayIdx && todayDoneLive) continue;
        if (state.gwDays[i] == null) remainingUndecided++;
    }
    const needed = 5 - completedCount;
    // "critical": every remaining day must land as a win to still hit 5/7.
    // "doomed": even a clean sweep of what's left can't reach 5/7 anymore.
    const warnClass = needed <= 0 ? ""
        : needed === remainingUndecided ? "gw-pip-critical"
        : needed > remainingUndecided ? "gw-pip-doomed"
        : "";

    const pips = Array.from({ length: 7 }, (_, i) => {
        const label = DAY_LABELS[i];
        const val = state.gwDays[i];
        if (i === todayIdx && (todayDoneLive || val === "done")) {
            return `<div class="gw-pip completed" title="${label}">${svgIcon("check")}</div>`;
        }
        if (i === todayIdx) {
            return `<div class="gw-pip current ${warnClass}" title="${label} (today)">${svgIcon("star", "gw-star")}</div>`;
        }
        if (val === "done") return `<div class="gw-pip completed" title="${label}">${svgIcon("check")}</div>`;
        if (val === "missed") return `<div class="gw-pip missed" title="${label} (missed)">${svgIcon("x")}</div>`;
        // Undecided: derive a display-only "missed" for past days so the row
        // still reads correctly even if a day was never explicitly resolved.
        if (i < todayIdx) return `<div class="gw-pip missed" title="${label} (missed)">${svgIcon("x")}</div>`;
        return `<div class="gw-pip ${warnClass}" title="${label}"></div>`;
    }).join("");

    const warnText = warnClass === "gw-pip-critical"
        ? `<div class="gw-warn-text gw-warn-critical">You must complete every remaining day to hit this week's goal.</div>`
        : warnClass === "gw-pip-doomed"
        ? `<div class="gw-warn-text gw-warn-doomed">You can no longer hit this week's goal.</div>`
        : "";

    return `
    <div class="gw-widget">
        <div class="gw-header">
            <span class="gw-title">Weekly Progress</span>
            <span class="gw-count">${completedCount}/7</span>
        </div>
        <div class="gw-bar">${pips}</div>
        ${warnText}
        <div class="gw-footer">
            <span>Reward Progress: <b>${state.gwPoints}/${GW_MAX_POINTS}</b></span>
            <span id="gw-reset-timer">--</span>
        </div>
    </div>`;
}

function renderWeeklyStreakEditor() {
    const pips = Array.from({ length: 7 }, (_, i) => {
        const label = DAY_LABELS[i];
        const val = gwDraft[i];
        const cls = val === "done" ? "completed" : val === "missed" ? "missed" : "";
        const mark = val === "done" ? svgIcon("check") : val === "missed" ? svgIcon("x") : "";
        return `<div class="gw-pip ${cls}" title="${label}" onclick="cycleWeeklyDay(${i})">${mark}</div>`;
    }).join("");

    return `
    <div class="gw-widget">
        <div class="gw-header">
            <span class="gw-title">Weekly Progress</span>
            <span class="gw-edit-hint">Tap a day: done → missed → clear</span>
        </div>
        <div class="gw-bar editable">${pips}</div>
        <div class="gw-edit-actions">
            <button type="button" class="gw-btn gw-btn-cancel" onclick="cancelWeeklyProgressEdit()">Cancel</button>
            <button type="button" class="gw-btn gw-btn-save" onclick="saveWeeklyProgressEdit()">Save</button>
        </div>
    </div>`;
}

// --- UI Logic ---
function buildDashboard() {
    const visibleGames = games.filter(g => !state.hidden.includes(g.id));
    if (!visibleGames.some(g => g.id === state.activeGame)) {
        state.activeGame = visibleGames[0]?.id || null;
    }

    // Game tab bar (also used as quick-jump on desktop)
    document.getElementById("quick-nav").innerHTML = visibleGames
        .map(g => {
            const { done, total } = taskCounts(g);
            const doneAll = total > 0 && done === total;
            const isActive = g.id === state.activeGame;
            return `<button type="button" class="quick-pill ${g.style} ${doneAll ? "done" : ""} ${isActive ? "active" : ""}" onclick="setActiveGame('${g.id}')" title="${g.name}">
                <span class="quick-pill-icon"><img src="images/${g.icon}" alt="${g.name}"></span>
                <span class="quick-pill-name">${g.name}</span>
                <span class="quick-pill-count">${done}/${total}</span>
            </button>`;
        }).join("");

    // Game Sections
    document.getElementById("main-dashboard").innerHTML = games
        .map(g => {
            const { done, total } = taskCounts(g);
            const isCollapsed = state.collapsed.includes(g.id);
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            // The Challenge tab only exists for games with live-service
            // content, so the tab set differs per game - fall back to Daily
            // if the globally-shared activeType doesn't apply to whichever
            // game is rendering (e.g. it was left on "Challenge" and the
            // user switched to HI3, which has no such tab).
            // A game without a Weekly or Monthly list (Petit Planet) gets no
            // tab for it, rather than an "all hidden" message.
            const types = [
                ...["d", "w", ...(state.hideMonthly ? [] : ["m"])].filter(type => (g[TYPE_KEYS[type]] || []).length),
                ...(gameHasChallengeTab(g) && state.challengeEnabled ? ["a"] : []),
            ];
            const activeType = types.includes(state.activeType) ? state.activeType : "d";
            const isActiveGame = g.id === state.activeGame;
            return `
            <div id="section-${g.id}" class="game-section ${g.style} ${!state.hidden.includes(g.id) ? "visible" : ""} ${isCollapsed ? "collapsed" : ""} ${isActiveGame ? "active-game" : ""}">
                <div class="game-header" onclick="toggleCollapse('${g.id}')">
                    <h2 class="game-title">${g.name}</h2>
                    <div class="game-header-right">
                        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                        <span class="game-progress">${done}/${total}</span>
                        ${svgIcon("chevron-down", "collapse-arrow")}
                    </div>
                </div>
                <div class="type-tabs">
                    ${types.map(type => `<button type="button" class="type-tab ${activeType === type ? "active" : ""}" onclick="setActiveType('${type}')">${TYPE_LABELS[type]}</button>`).join("")}
                </div>
                <div class="task-grid">
                    ${["d", "w", "m"].filter(type => types.includes(type)).map(type =>
                        `<div class="task-column ${activeType === type ? "type-active" : ""}"><div class="column-title"><span class="column-dot"></span>${TYPE_LABELS[type]}</div>${drawList(g, type)}</div>`).join("")}
                    ${gameHasChallengeTab(g) && state.challengeEnabled ? `<div class="task-column ${activeType === "a" ? "type-active" : ""}"><div class="column-title"><span class="column-dot"></span>Challenge</div>${renderChallengeColumn(g) || hiddenListMessage(g, "a")}</div>` : ""}
                </div>
                ${g.id === "gi" ? renderWeeklyStreak() : ""}
            </div>`;
        }).join("");

    applyGlobalVisibility();
    updateMenu();
    updateLiveText();
}

// One Daily/Weekly/Monthly list, or a pointer to Settings > Items when the
// user has hidden every task in it.
function drawList(g, type) {
    const list = g[TYPE_KEYS[type]] || [];
    const html = list.map((t, i) => drawItem(g.id, type, i, t)).join("");
    return html.trim() ? html : hiddenListMessage(g, type);
}

function hiddenListMessage(g, type) {
    return `<div class="column-empty">
        <span>All ${TYPE_LABELS[type]} tasks are hidden.</span>
        <button type="button" class="s-link" onclick="openItemsSettings('${g.id}')">Manage items</button>
    </div>`;
}

function drawItem(gid, type, idx, t) {
    const id = `${gid}-${type}-${idx}`;

    if (!state.hidden) state.hidden = [];

    if (state.hidden.includes(id)) return "";

    const isObj = typeof t === "object";
    const hasSub = isObj && Array.isArray(t.sub);

    const label = isObj ? t.label : t;
    const checked = state.checked[id] ? "checked" : "";

    const open = hasSub && state.menus.includes(id);

    let counterLabel = "";
    if (hasSub) {
        const done = t.sub.filter((_, si) => state.checked[`${id}-s-${si}`]).length;
        const total = t.min || t.sub.length;
        counterLabel = ` <span class="task-count">(${done}/${total})</span>`;
    }

    return `
        <div class="checklist-wrapper">
            <div class="checklist-main" onclick="toggleTask('${id}', ${hasSub}, ${hasSub ? t.sub.length : 0})">
                <input type="checkbox" class="form-check-input" ${checked} onclick="event.stopPropagation(); toggleTask('${id}', ${hasSub}, ${hasSub ? t.sub.length : 0})">
                <span class="task-label ${state.checked[id] ? "strikethrough" : ""}">${label}${counterLabel}</span>
            </div>
            ${hasSub ? `<div class="checklist-toggle-box ${open ? "active" : ""}" onclick="toggleMenu('${id}', event)">${svgIcon("chevron-down", `toggle-arrow${open ? " rotated" : ""}`)}</div>` : ""}
        </div>
        ${hasSub ? `<div class="subtask-container ${open ? "open" : ""}">
            ${t.sub.map((s, si) => `
                <div class="checklist-wrapper">
                    <div class="checklist-main" onclick="toggleTask('${id}-s-${si}')">
                        <input type="checkbox" class="form-check-input" ${state.checked[`${id}-s-${si}`] ? "checked" : ""} onclick="event.stopPropagation(); toggleTask('${id}-s-${si}')">
                        <span class="task-label ${state.checked[`${id}-s-${si}`] ? "strikethrough" : ""}">${s}</span>
                    </div>
                </div>`).join("")}
        </div>` : ""}`;
}

window.toggleTask = (id, isP, count) => {
    state.checked[id] = !state.checked[id];

    if (isP) {
        for (let i = 0; i < count; i++) {
            state.checked[`${id}-s-${i}`] = state.checked[id];
        }
    }

    if (id.includes("-s-")) {
        const parentId = id.split("-s-")[0];
        const [gid, type, idx] = parentId.split("-");

        const g = games.find(x => x.id === gid);
        const taskTypeMap = { d: "daily", w: "weekly", m: "monthly" };
        const task = g[taskTypeMap[type]][idx];

        if (typeof task === "object") {
            const done = task.sub.filter((_, si) => state.checked[`${parentId}-s-${si}`]).length;
            const target = task.min || task.sub.length;
            state.checked[parentId] = done >= target;
        }
    }

    // Keep ZZZ's standalone Login and the Login entry inside Errands in
    // sync, from whichever direction they were toggled.
    if (id === ZZZ_LOGIN_ID) {
        state.checked[ZZZ_ERRANDS_LOGIN_ID] = state.checked[id];
        const done = ZZZ_ERRANDS_TASK.sub.filter((_, si) => state.checked[`${ZZZ_ERRANDS_ID}-s-${si}`]).length;
        state.checked[ZZZ_ERRANDS_ID] = done >= (ZZZ_ERRANDS_TASK.min || ZZZ_ERRANDS_TASK.sub.length);
    } else if (id === ZZZ_ERRANDS_LOGIN_ID) {
        state.checked[ZZZ_LOGIN_ID] = state.checked[id];
    } else if (id === ZZZ_ERRANDS_ID) {
        state.checked[ZZZ_LOGIN_ID] = state.checked[id];
    }

    window.save();
    buildDashboard();
};

window.toggleMenu = (id, e) => {
    e.stopPropagation();
    state.menus = state.menus.includes(id) ? state.menus.filter((m) => m !== id) : [...state.menus, id];
    window.save();
    buildDashboard();
};

window.buildDashboard = buildDashboard;

// --- Timer Logic ---
function updateLiveText() {
    const now = Date.now();
    const pad = (n) => n.toString().padStart(2, "0");
    // The countdowns follow the game on screen: Petit Planet resets at 6am,
    // the others at 4am.
    const hour = resetHourOf(games.find(g => g.id === state.activeGame));
    const d = getReset("d", new Date(now), hour) - now;
    const daily = `${pad(Math.floor(d / 3600000))}:${pad(Math.floor((d % 3600000) / 60000))}:${pad(Math.floor((d % 60000) / 1000))}`;
    // Compact ("5d") for the phone strip; "5d 3h" where there's room
    // (data-format="long", the desktop sidebar).
    const span = (type, long) => {
        const ms = Math.max(0, getReset(type, new Date(now), hour) - now);
        if (!long) return Math.ceil(ms / 86400000) + "d";
        const days = Math.floor(ms / 86400000);
        const hours = Math.floor((ms % 86400000) / 3600000);
        return days > 0 ? `${days}d ${hours}h` : `${hours}h`;
    };
    document.querySelectorAll("[data-timer]").forEach(el => {
        const type = el.dataset.timer;
        el.textContent = type === "d" ? daily : span(type, el.dataset.format === "long");
    });

    const gwTimer = document.getElementById("gw-reset-timer");
    if (gwTimer) {
        const msLeft = Math.max(0, state.gwCycleEnd - now);
        const daysLeft = Math.floor(msLeft / 86400000);
        const hoursLeft = Math.floor((msLeft % 86400000) / 3600000);
        gwTimer.innerText = `Resets in ${daysLeft}d ${hoursLeft}h`;
    }
}

// --- Settings page ---
// Four tabs: General (display, games, weekly streak, about), Items (show or
// hide any task, one game at a time), Notifications (reminders) and Sync.
// Everything is rebuilt as HTML on each updateMenu(), like the rest of the app.

const SETTINGS_TABS = [
    { id: "general", label: "General" },
    { id: "items", label: "Items" },
    { id: "notifications", label: "Notifications" },
    { id: "sync", label: "Sync" },
];
const SYNC_GUIDE_URL = "https://github.com/NazhRomar/Gacha-Checklist/tree/main/sync-worker";

function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

window.setSettingsTab = (tab) => {
    settingsTab = tab;
    settingsNotice = null;
    updateMenu();
};

// Text fields write here as you type (see settingsDraft).
window.setSettingsDraft = (field, value) => {
    settingsDraft[field] = value;
};

function showSettingsNotice(text, kind = "ok") {
    settingsNotice = { text, kind };
    clearTimeout(settingsNoticeTimer);
    if (kind === "ok") {
        settingsNoticeTimer = setTimeout(() => {
            settingsNotice = null;
            updateMenu();
        }, 5000);
    }
    updateMenu();
}

// An error notice stays up until the next change that works - then it's
// stale, so drop it (success notices clear themselves on a timer).
function clearSettingsError() {
    if (settingsNotice && settingsNotice.kind === "error") settingsNotice = null;
}

// --- Building blocks ---

function toggleVisual(on) {
    return `<span class="settings-toggle ${on ? "on" : ""}" aria-hidden="true"><span class="settings-toggle-thumb"></span></span>`;
}

function rowText(label, sub) {
    return `<span class="settings-row-text">
        <span class="settings-row-label">${label}</span>
        ${sub ? `<span class="settings-row-sub">${sub}</span>` : ""}
    </span>`;
}

// A whole-row switch. `label`/`sub` are trusted HTML - escape user text first.
function settingsSwitch(on, onclick, label, { sub, icon, badge } = {}) {
    return `<button type="button" class="settings-row" role="switch" aria-checked="${on}" onclick="${onclick}">
        <span class="settings-row-main">
            ${icon ? `<img class="settings-row-icon" src="images/${icon}" alt="">` : ""}
            ${badge ? `<span class="opt-item-badge ${badge.style}">${badge.text}</span>` : ""}
            ${rowText(label, sub)}
        </span>
        ${toggleVisual(on)}
    </button>`;
}

function settingsActionRow(label, onclick, { sub, danger } = {}) {
    return `<button type="button" class="settings-row settings-action-row ${danger ? "danger" : ""}" onclick="${onclick}">
        <span class="settings-row-main">${rowText(label, sub)}</span>
        ${svgIcon("chevron-right", "settings-row-chevron")}
    </button>`;
}

function settingsGroup(title, body, { action, desc, count } = {}) {
    const head = title || action
        ? `<div class="settings-group-head">
            <h3 class="settings-group-title">${title}${count ? ` <span class="settings-count">${count}</span>` : ""}</h3>
            ${action || ""}
        </div>`
        : "";
    return `<section class="settings-group">
        ${head}
        ${desc ? `<p class="settings-group-desc">${desc}</p>` : ""}
        <div class="settings-group-body">${body}</div>
    </section>`;
}

// Radio-style segmented control. onclickFor(value) returns the handler.
function segmented(label, options, current, onclickFor) {
    return `<div class="seg" role="radiogroup" aria-label="${label}">
        ${options.map(o => `<button type="button" class="seg-btn ${o.value === current ? "active" : ""}" role="radio" aria-checked="${o.value === current}" onclick="${onclickFor(o.value)}">${o.label}</button>`).join("")}
    </div>`;
}

// A labelled form field. When the control holds a text/time input, the label
// and hint are tied to the first one (for= / aria-describedby) so screen
// readers announce "Worker URL" rather than the placeholder. Fields made of
// buttons (day chips, segmented) carry their own aria-labels instead.
let fieldSeq = 0;
function field(label, control, hint) {
    const id = `s-field-${++fieldSeq}`;
    const hasInput = control.includes("<input");
    const describedBy = hint && hasInput ? ` aria-describedby="${id}-hint"` : "";
    const ctl = hasInput ? control.replace("<input", `<input id="${id}"${describedBy}`) : control;
    const labelEl = hasInput
        ? `<label class="s-field-label" for="${id}">${label}</label>`
        : `<span class="s-field-label">${label}</span>`;
    return `<div class="s-field">
        ${labelEl}
        ${ctl}
        ${hint ? `<span class="s-field-hint" id="${id}-hint">${hint}</span>` : ""}
    </div>`;
}

// --- General ---

function renderSettingsGeneral() {
    const checklist = settingsSwitch(!state.hideMonthly, "toggleConfig('monthly')", "Show Monthly tasks")
        + settingsSwitch(!state.hideTimers, "toggleConfig('timers')", "Show reset timers", { sub: "Countdowns to the next resets" })
        + settingsSwitch(state.challengeEnabled, "toggleConfig('challenge')", "Challenge tab", { sub: "Endgame modes like Spiral Abyss, with live dates" });

    const gameRows = games.map(g =>
        settingsSwitch(!state.hidden.includes(g.id), `toggleConfig('game', '${g.id}')`, g.name, { icon: g.icon })
    ).join("");

    let streak = settingsSwitch(state.gwEnabled, "toggleConfig('weeklystreak')", "Weekly Streak", {
        badge: { style: "gi-theme", text: "GI" },
        sub: "Commissions + resin on 5 of 7 days earns a reward point",
    });
    if (state.gwEnabled) {
        streak += settingsActionRow("Edit this week's days", "startWeeklyProgressEdit()", { sub: "Opens the streak on the Checklist" })
            + `<div class="settings-row settings-static-row">
                <span class="settings-row-main">${rowText("Reward points", "Earned this cycle")}</span>
                <span class="stepper" role="group" aria-label="Reward points">
                    <button type="button" class="stepper-btn" onclick="stepRewardPoints(-1)" aria-label="One point fewer" ${state.gwPoints <= 0 ? "disabled" : ""}>${svgIcon("minus")}</button>
                    <output class="stepper-value" aria-live="polite">${state.gwPoints}/${GW_MAX_POINTS}</output>
                    <button type="button" class="stepper-btn" onclick="stepRewardPoints(1)" aria-label="One point more" ${state.gwPoints >= GW_MAX_POINTS ? "disabled" : ""}>${svgIcon("plus")}</button>
                </span>
            </div>`;
    }

    const about = `<dl class="settings-about">
        <div><dt>Last updated</dt><dd id="last-updated">${escapeHtml(state.up || "-")}</dd></div>
        <div><dt>Last reset</dt><dd id="last-reset">${escapeHtml(state.rs || "-")}</dd></div>
        <div><dt>App</dt><dd id="sw-status" class="sw-status">${swStatusHtml}</dd></div>
    </dl>`;

    return settingsGroup("Checklist", checklist)
        + settingsGroup("Games", gameRows, { desc: "Games you turn off disappear from every tab." })
        + settingsGroup("Weekly Streak", streak)
        + settingsGroup("About", about);
}

// --- Items ---

window.setItemsGame = (gid) => {
    itemsGame = gid;
    updateMenu();
};

function updateHidden(hidden) {
    state.hidden = hidden;
    window.save();
    buildDashboard();
}

window.toggleItem = (id) => updateHidden(toggleHidden(state.hidden, id));

window.setItemsVisible = (gid, type, visible) =>
    updateHidden(setListVisible(state.hidden, games.find(g => g.id === gid), type, visible));

window.resetItems = (gid) => {
    const g = games.find(x => x.id === gid);
    updateHidden(resetGameItems(state.hidden, g));
    showSettingsNotice(`${g.name} items are back to the defaults.`, "ok");
};

// From the checklist's "all tasks hidden" message.
window.openItemsSettings = (gid) => {
    itemsGame = gid;
    settingsTab = "items";
    settingsNotice = null;
    setAppTab("settings");
    window.scrollTo(0, 0);
};

function itemSub(t) {
    if (typeof t !== "object") return "";
    if (Array.isArray(t.sub)) return `${t.min ? `Any ${t.min} of ` : ""}${t.sub.length} sub-tasks`;
    return t.optional ? "Optional" : "";
}

function renderSettingsItems() {
    const g = games.find(x => x.id === itemsGame) || games.find(x => x.id === state.activeGame) || games[0];
    itemsGame = g.id;

    let html = `<div class="items-games" role="radiogroup" aria-label="Game">
        ${games.map(x => `<button type="button" role="radio" aria-checked="${x.id === g.id}" class="items-game ${x.style} ${x.id === g.id ? "active" : ""}" onclick="setItemsGame('${x.id}')" title="${x.name}">
            <img src="images/${x.icon}" alt=""><span>${x.badge}</span>
        </button>`).join("")}
    </div>`;

    if (state.hidden.includes(g.id)) {
        html += `<div class="settings-callout">${g.name} is turned off, so these don't show anywhere.
            <button type="button" class="s-link" onclick="toggleConfig('game', '${g.id}')">Turn it on</button></div>`;
    }

    ["d", "w", "m", "a"].forEach(type => {
        const list = g[TYPE_KEYS[type]] || [];
        if (!list.length) return;
        const ids = listIds(g, type);
        const shown = ids.filter(id => !state.hidden.includes(id)).length;
        const allShown = shown === ids.length;
        const action = `<button type="button" class="s-link" onclick="setItemsVisible('${g.id}', '${type}', ${!allShown})">${allShown ? "Hide all" : "Show all"}</button>`;
        const desc = type === "m" && state.hideMonthly ? "Monthly tasks are turned off in General."
            : type === "a" && !state.challengeEnabled ? "The Challenge tab is turned off in General."
            : "";
        const rows = list.map((t, i) =>
            settingsSwitch(!state.hidden.includes(ids[i]), `toggleItem('${ids[i]}')`, escapeHtml(taskLabel(t)), { sub: itemSub(t) })
        ).join("");
        html += settingsGroup(TYPE_LABELS[type], rows, { action, desc, count: `${shown} of ${ids.length}` });
    });

    if (gameHasChallengeTab(g) && !g.abyss) {
        html += `<p class="settings-note">${g.name}'s endgame challenges come from the live calendar and change every cycle, so they're shown or hidden all together with the Challenge tab switch in General.</p>`;
    }

    html += settingsGroup("", settingsActionRow(`Reset ${g.name} to defaults`, `resetItems('${g.id}')`, { sub: "Shows every task except the optional ones" }));
    return html;
}

// --- Notifications ---

const TIME_INPUT = (value, onchange, label) =>
    `<input type="time" class="s-input s-input-time" value="${value}" onchange="${onchange}" aria-label="${label}" required>`;

// The game buttons on a reminder: which of the games it could cover it does.
function gameChips(r, cfg) {
    const eligible = eligibleGames(r, cfg);
    if (!eligible.length) {
        return field("Games", `<p class="s-field-hint">None of the games you have on cover this.</p>`);
    }
    const chips = eligible.map(g => {
        const on = !r.skipGames.includes(g.id);
        return `<button type="button" class="day-chip game-chip ${g.style} ${on ? "on" : ""}" aria-pressed="${on}" title="${escapeHtml(g.name)}" onclick="toggleReminderGame('${r.id}', '${g.id}')">
            <img src="images/${g.icon}" alt="">${g.badge}
        </button>`;
    }).join("");
    return field("Games", `<div class="game-chips" role="group" aria-label="Games">${chips}</div>`);
}

function renderResetEditor(r, cfg) {
    const mode = r.at === "reset" ? "reset" : "time";
    return field("When", segmented("When", [
        { value: "reset", label: "At each game's reset" },
        { value: "time", label: "At a set time" },
    ], mode, v => v === "reset" ? `setResetReminderAt('${r.id}', 'reset')` : `setResetReminderAt('${r.id}', '${r.at === "reset" ? "09:00" : r.at}')`),
        mode === "reset" ? "Most games reset at 04:00, Petit Planet at 06:00. Games that reset together share one notification." : "")
        + (mode === "time" ? field("Time", TIME_INPUT(r.at, `setResetReminderAt('${r.id}', this.value)`, "Reminder time"), "On the reset day. A time before a game's reset means the night after.") : "")
        + gameChips(r, cfg);
}

const DEADLINE_HINTS = {
    w: "The day before the weekly reset (Sunday), if any weeklies are left.",
    m: "The last day of the month, if any monthlies are left.",
    a: "The day before a Challenge season ends, if you haven't checked it off. Dates come from the live calendar.",
};

function renderDeadlineEditor(r, cfg) {
    const off = r.cadence === "a" && !state.challengeEnabled
        ? `<div class="settings-callout">The Challenge tab is turned off in General, so this has nothing to remind you about.</div>`
        : "";
    return off
        + field("Time", TIME_INPUT(r.time, `setReminderField('${r.id}', 'time', this.value)`, "Reminder time"), DEADLINE_HINTS[r.cadence])
        + gameChips(r, cfg);
}

const PCT_CHOICES = [10, 20, 30, 40, 50, 60, 70, 80, 90];

function renderCustomEditor(r, cfg) {
    const w = listWords(r.list);
    const days = `<div class="day-chips" role="group" aria-label="Days">
        ${DAY_NAMES.map((d, i) => `<button type="button" class="day-chip ${r.days.includes(i) ? "on" : ""}" aria-pressed="${r.days.includes(i)}" onclick="toggleReminderDay('${r.id}', ${i})">${d}</button>`).join("")}
    </div>`;

    let timeInputs;
    if (r.mode === "random") {
        timeInputs = `<div class="time-window">
            ${TIME_INPUT(r.from, `setReminderField('${r.id}', 'from', this.value)`, "Earliest time")}
            <span aria-hidden="true">to</span>
            ${TIME_INPUT(r.to, `setReminderField('${r.id}', 'to', this.value)`, "Latest time")}
        </div>`;
    } else if (r.mode === "before") {
        const hours = Array.from({ length: MAX_HOURS_BEFORE }, (_, i) => i + 1);
        timeInputs = `<select class="s-input s-select" aria-label="Hours before reset" onchange="setReminderField('${r.id}', 'before', this.value)">
            ${hours.map(n => `<option value="${n}" ${n === r.before ? "selected" : ""}>${n} hour${n === 1 ? "" : "s"} before reset</option>`).join("")}
        </select>`;
    } else {
        timeInputs = TIME_INPUT(r.time, `setReminderField('${r.id}', 'time', this.value)`, "Reminder time");
    }
    const timeHint = r.mode === "random" ? "A new random time in this window each day."
        : r.mode === "before" ? "Counted from each game's own reset time."
        : "";

    const pcts = PCT_CHOICES.includes(r.pct) ? PCT_CHOICES : [...PCT_CHOICES, r.pct].sort((a, b) => a - b);
    const pct = `<select class="s-input s-select" aria-label="Share done" onchange="setReminderField('${r.id}', 'pct', this.value)">
        ${pcts.map(n => `<option value="${n}" ${n === r.pct ? "selected" : ""}>Under ${n}% done</option>`).join("")}
    </select>`;
    const sendHint = r.condition === "any" ? `Skipped once every chosen game's ${w.lower} are done. The notification lists what's left.`
        : r.condition === "under" ? `Skipped once ${r.pct}% of the chosen games' ${w.lower} are done.`
        : "";

    return field("Name", `<input type="text" class="s-input" maxlength="60" value="${escapeHtml(r.label)}" placeholder="Optional - also the notification title" onchange="setReminderField('${r.id}', 'label', this.value)">`)
        + field("Checks", segmented("Checks", [
            { value: "d", label: "Dailies" },
            { value: "w", label: "Weeklies" },
            { value: "m", label: "Monthlies" },
        ], r.list, v => `setReminderField('${r.id}', 'list', '${v}')`))
        + (usesDays(r) ? field("Days", days, r.mode === "before" ? "The game day that's ending." : "") : "")
        + field("Time", segmented("Time", [
            { value: "fixed", label: "Set time" },
            { value: "random", label: "Random" },
            { value: "before", label: "Before reset" },
        ], r.mode, v => `setReminderField('${r.id}', 'mode', '${v}')`) + timeInputs, timeHint)
        + field("Send", segmented("Send", [
            { value: "always", label: "Always" },
            { value: "any", label: "If unfinished" },
            { value: "under", label: "If under %" },
        ], r.condition, v => `setReminderField('${r.id}', 'condition', '${v}')`) + (r.condition === "under" ? pct : ""), sendHint)
        + gameChips(r, cfg)
        + `<button type="button" class="s-btn s-btn-danger-ghost" onclick="deleteReminder('${r.id}')">Delete reminder</button>`;
}

const EDITORS = { reset: renderResetEditor, deadline: renderDeadlineEditor, custom: renderCustomEditor };

function renderReminder(r, cfg) {
    const { title, subtitle } = describeReminder(r, eligibleGames(r, cfg));
    const open = expandedReminder === r.id;
    return `<div class="reminder ${open ? "open" : ""} ${r.enabled ? "" : "off"}">
        <div class="reminder-head">
            <button type="button" class="reminder-summary" aria-expanded="${open}" onclick="expandReminder('${r.id}')">
                ${rowText(escapeHtml(title), escapeHtml(subtitle))}
                ${svgIcon("chevron-right", "reminder-chevron")}
            </button>
            <button type="button" class="reminder-switch" role="switch" aria-checked="${r.enabled}" aria-label="${escapeHtml(title)}" onclick="toggleReminder('${r.id}')">${toggleVisual(r.enabled)}</button>
        </div>
        ${open ? `<div class="reminder-editor">${EDITORS[r.kind](r, cfg)}</div>` : ""}
    </div>`;
}

function renderSettingsNotifications() {
    const cfg = loadPushCfg();

    if (!cfg.subscribed) {
        const blocked = !IS_NATIVE_APP && typeof Notification !== "undefined" && Notification.permission === "denied";
        let body = `<p class="settings-lead">Get a heads-up when each game resets, a last call before the week, month or a challenge ends, and reminders at times you choose &mdash; each one naming the games that still have tasks left.</p>`;
        if (blocked) {
            body += `<div class="settings-callout">Notifications are blocked for this site. Allow them in your browser's site settings, then come back here.</div>`;
        }
        if (!IS_NATIVE_APP && !loadSyncCfg().workerUrl) {
            body += field("Worker URL",
                `<input type="url" class="s-input" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://your-worker.workers.dev" value="${escapeHtml(settingsDraft.workerUrl)}" oninput="setSettingsDraft('workerUrl', this.value)">`,
                `On the website, notifications are sent by your own Cloudflare Worker (the same one Sync uses). <a href="${SYNC_GUIDE_URL}" target="_blank" rel="noopener">Setup guide</a>`);
        }
        body += `<button type="button" class="s-btn s-btn-primary s-btn-block" onclick="enablePushNotifications()" ${blocked ? "disabled" : ""}>Turn on notifications</button>`;
        return settingsGroup("Notifications", `<div class="settings-pad">${body}</div>`);
    }

    const resets = cfg.reminders.filter(r => r.kind === "reset");
    const deadlines = cfg.reminders.filter(r => r.kind === "deadline");
    const custom = cfg.reminders.filter(r => r.kind === "custom");
    const full = custom.length >= MAX_CUSTOM_REMINDERS;
    const shown = reminderGames();

    let html = settingsGroup("Games",
        shown.map(g => settingsSwitch(!cfg.offGames.includes(g.id), `toggleNotifyGame('${g.id}')`, g.name, { icon: g.icon })).join("")
        || `<p class="settings-note">Every game is turned off in General.</p>`,
        { desc: "Reminders only cover the games turned on here. Games turned off in General are left out too." });

    html += settingsGroup("Reset reminders", resets.map(r => renderReminder(r, cfg)).join(""),
        { desc: "When each game's lists reset, or at a set time that day." });

    html += settingsGroup("Last calls", deadlines.map(r => renderReminder(r, cfg)).join(""),
        { desc: "Before the week, the month or a challenge ends, only if you still have something left." });

    html += settingsGroup("Your reminders",
        (custom.length ? custom.map(r => renderReminder(r, cfg)).join("") : `<p class="settings-note">No reminders yet.</p>`)
        + `<div class="settings-pad"><button type="button" class="s-btn s-btn-secondary s-btn-block" onclick="addReminder()" ${full ? "disabled" : ""}>${full ? `Up to ${MAX_CUSTOM_REMINDERS} reminders` : `${svgIcon("plus")}Add reminder`}</button></div>`,
        { desc: "On the days you pick: at a set time, a random time in a window, or some hours before reset. Tap one to edit it." });

    html += `<p class="settings-note">${IS_NATIVE_APP
        ? "Reminders are scheduled on this phone for the next 30 days and top up whenever you open the app. They may arrive a few minutes late unless Gacha Checklist is allowed to set exact alarms."
        : "Your Worker has the next 2 weeks of reminders, topped up whenever you open the site."}</p>`;
    html += `<div class="settings-pad s-btn-stack">
        <button type="button" class="s-btn s-btn-secondary s-btn-block" onclick="sendTestNotification()">Send a test notification</button>
        <button type="button" class="s-btn s-btn-danger-ghost s-btn-block" onclick="disablePushNotifications()">Turn off notifications</button>
    </div>`;
    return html;
}

// --- Sync ---

function renderSettingsSync() {
    const cfg = loadSyncCfg();
    const on = cfg.enabled && cfg.workerUrl && cfg.pin;

    if (on && !syncEditing) {
        let host = cfg.workerUrl;
        try { host = new URL(cfg.workerUrl).host; } catch (e) { /* show as typed */ }
        return settingsGroup("Sync", `<div class="settings-pad">
            <div id="sync-status" class="sync-status-line" role="status">${syncStatusHtml}</div>
            <dl class="settings-about">
                <div><dt>Worker</dt><dd>${escapeHtml(host)}</dd></div>
                <div><dt>PIN</dt><dd>&bull;&bull;&bull;&bull;&bull;&bull;</dd></div>
            </dl>
            <div class="s-btn-row">
                <button type="button" class="s-btn s-btn-primary" onclick="syncNow()">Sync now</button>
                <button type="button" class="s-btn s-btn-secondary" onclick="editSyncSettings()">Edit details</button>
            </div>
        </div>`, { desc: "Changes sync automatically a couple of seconds after you make them, and whenever you come back to the app." })
            + `<div class="settings-pad"><button type="button" class="s-btn s-btn-danger-ghost s-btn-block" onclick="disableSync()">Turn off sync</button></div>`;
    }

    if (!syncEditing && !settingsDraft.workerUrl && cfg.workerUrl) settingsDraft.workerUrl = cfg.workerUrl;

    const form = `<div class="settings-pad">
        <p class="settings-lead">Keep your checklist the same on every device. Sync uses a small Cloudflare Worker you host yourself, free. <a href="${SYNC_GUIDE_URL}" target="_blank" rel="noopener">Setup guide</a></p>
        ${field("Worker URL", `<input type="url" class="s-input" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://your-worker.workers.dev" value="${escapeHtml(settingsDraft.workerUrl)}" oninput="setSettingsDraft('workerUrl', this.value)">`)}
        ${field("PIN", `<div class="s-input-group">
            <input type="${showPin ? "text" : "password"}" class="s-input" autocomplete="off" spellcheck="false" value="${escapeHtml(settingsDraft.pin)}" oninput="setSettingsDraft('pin', this.value)">
            <button type="button" class="s-btn s-btn-secondary" onclick="toggleShowPin()" aria-pressed="${showPin}">${showPin ? "Hide" : "Show"}</button>
        </div>`, "6+ letters, numbers, - or _. Use the same PIN on every device - anyone with the URL and PIN can see and change your checklist.")}
        <div class="s-btn-row">
            <button type="button" class="s-btn s-btn-primary" onclick="saveSyncSettings()">${syncEditing ? "Save" : "Turn on sync"}</button>
            ${syncEditing ? `<button type="button" class="s-btn s-btn-secondary" onclick="cancelSyncEdit()">Cancel</button>` : ""}
        </div>
    </div>`;
    return settingsGroup("Sync", form);
}

// --- Render ---

// True when a background re-render was skipped because a Settings text
// field had focus (it would wipe the field). It runs once focus leaves.
let settingsRenderPending = false;

function updateMenu() {
    const body = document.getElementById("settings-body");
    if (!body || state.appTab !== "settings") return;

    const active = document.activeElement;
    const focusInside = active && body.contains(active);
    if (focusInside && active.matches("input, textarea, select")) {
        settingsRenderPending = true;
        return;
    }
    settingsRenderPending = false;
    // Put keyboard focus back on the same control after the rebuild.
    const focusKey = focusInside ? active.getAttribute("onclick") : null;

    const tabs = `<div class="settings-tabs" role="tablist" aria-label="Settings sections">
        ${SETTINGS_TABS.map(t => `<button type="button" role="tab" id="settings-tab-${t.id}" class="settings-tab ${settingsTab === t.id ? "active" : ""}" aria-selected="${settingsTab === t.id}" aria-controls="settings-panel" onclick="setSettingsTab('${t.id}')">${t.label}</button>`).join("")}
    </div>`;
    const render = {
        general: renderSettingsGeneral,
        items: renderSettingsItems,
        notifications: renderSettingsNotifications,
        sync: renderSettingsSync,
    }[settingsTab] || renderSettingsGeneral;
    const notice = settingsNotice
        ? `<div class="settings-notice ${settingsNotice.kind}" role="${settingsNotice.kind === "error" ? "alert" : "status"}">${escapeHtml(settingsNotice.text)}</div>`
        : "";

    body.innerHTML = tabs + `<div class="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby="settings-tab-${settingsTab}">${notice}${render()}</div>`;

    if (focusKey) {
        for (const el of body.querySelectorAll("[onclick]")) {
            if (el.getAttribute("onclick") === focusKey) {
                el.focus();
                break;
            }
        }
    }
}

document.getElementById("settings-body").addEventListener("focusout", (e) => {
    if (!settingsRenderPending) return;
    const next = e.relatedTarget;
    if (next && e.currentTarget.contains(next) && next.matches("input, textarea, select")) return;
    // A tap on a Settings button re-renders by itself; this delay keeps the
    // pending render from replacing that button before its click lands.
    setTimeout(() => {
        if (settingsRenderPending) updateMenu();
    }, 250);
});

window.toggleConfig = (type, id) => {
    if (type === 'monthly') {
        state.hideMonthly = !state.hideMonthly;
    } else if (type === 'timers') {
        state.hideTimers = !state.hideTimers;
    } else if (type === 'weeklystreak') {
        state.gwEnabled = !state.gwEnabled;
    } else if (type === 'challenge') {
        state.challengeEnabled = !state.challengeEnabled;
        if (!state.challengeEnabled && state.activeType === "a") state.activeType = "d";
    } else if (type === 'game') {
        state.hidden = toggleHidden(state.hidden, id);
    }
    window.save();
    buildDashboard();
};

// --- Init ---

// Static icon slots in index.html (<span data-icon="name">). Runs before
// initApp() awaits anything, so the nav and brand never sit empty.
function hydrateIcons() {
    document.querySelectorAll("[data-icon]").forEach(el => {
        el.innerHTML = svgIcon(el.dataset.icon);
    });
}
hydrateIcons();

// Clears whatever lists have reset since they were last cleared: each game's
// Daily/Weekly/Monthly at its own reset hour (lib/resets.js), then Genshin's
// Spiral Abyss and Imaginarium Theater seasons. Runs at startup and every
// minute after, so a reset that happens while the app is open (Petit
// Planet's 6am) still clears it. Returns true if anything changed.
function clearList(g, type) {
    (g[TYPE_KEYS[type]] || []).forEach((t, i) => {
        const id = `${g.id}-${type}-${i}`;
        delete state.checked[id];
        if (typeof t === "object" && t.sub) {
            t.sub.forEach((_, si) => delete state.checked[`${id}-s-${si}`]);
        }
    });
}

function runResetChecks() {
    const now = new Date();
    let changed = false;

    for (const { gid, type } of dueResets(games, state, now)) {
        const g = games.find(x => x.id === gid);
        if (gid === "gi" && type === "d" && state.gwEnabled) {
            // The day that just ended is "yesterday" relative to the current
            // game day - NOT the next reset minus one day, which has already
            // rolled forward to tomorrow by the time this runs (e.g. opening
            // the app mid-afternoon), landing one weekday too far.
            const endedDay = gameDay(now);
            endedDay.setDate(endedDay.getDate() - 1);
            const endedDayIdx = mondayIndex(endedDay);
            // Don't clobber a day already explicitly resolved (e.g. via manual edit).
            if (state.gwDays[endedDayIdx] == null) {
                const done = state.checked[`gi-d-${GI_COMMISSIONS_IDX}`] && state.checked[`gi-d-${GI_RESIN_IDX}`];
                state.gwDays[endedDayIdx] = done ? "done" : "missed";
            }
        }
        if (gid === "gi" && type === "w") {
            if (state.gwEnabled && state.gwDays.filter(v => v === "done").length >= 5) {
                state.gwPoints = Math.min(GW_MAX_POINTS, state.gwPoints + 1);
            }
            state.gwDays = emptyWeek();
        }
        clearList(g, type);
        state.lastResets = { ...state.lastResets, [resetKey(gid, type)]: now.getTime() };
        if (resetHourOf(g) === RESET_HOUR) state[legacyResetField(type)] = now.getTime();
        changed = true;
    }

    // Spiral Abyss: a new season on the 16th, 4am (see abyssSeasonStart).
    const abyssStart = abyssSeasonStart(now);
    if (state.lastAbyss < abyssStart) {
        delete state.checked[`gi-a-${GI_ABYSS_IDX}`];
        state.lastAbyss = abyssStart;
        changed = true;
    }

    // Imaginarium Theater: a new season on the 1st, 4am - the same boundary
    // as the 4am games' Monthly reset. It runs alongside Spiral Abyss.
    const monthStart = currentReset("m", now);
    if (state.lastTheater < monthStart) {
        delete state.checked[`gi-a-${GI_THEATER_IDX}`];
        state.lastTheater = monthStart;
        changed = true;
    }

    if (changed) window.save(true);
    runWeeklyStreakCycleCheck();
    return changed;
}

async function initApp() {
    // Adopt any synced state before running the local reset checks below -
    // otherwise a freshly-installed (or just-cleared) device's "just booted"
    // timestamp would beat out real progress synced from another device,
    // since the reset checks themselves call save() and bump upTs to now.
    const cfg = loadSyncCfg();
    if (cfg.enabled && cfg.workerUrl && cfg.pin) {
        await syncPull();
    }

    runResetChecks();
    // Started only now, after the sync pull above, for the same reason.
    setInterval(() => {
        if (runResetChecks()) buildDashboard();
    }, 60000);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && runResetChecks()) buildDashboard();
    });

    // A tapped notification on the website opens "./?game=<id>".
    const fromNotification = new URLSearchParams(location.search).get("game");
    if (fromNotification) {
        history.replaceState(null, "", location.pathname);
        if (games.some(g => g.id === fromNotification) && !state.hidden.includes(fromNotification)) {
            state.activeGame = fromNotification;
            state.appTab = "checklist";
        }
    }

    buildDashboard();
    if (state.appTab === "banners") renderBannersView();
    // Prime every Challenge-tab game's live calendar data (banners + challenge
    // dates) in the background, so the tab's status line/rows are accurate as
    // soon as they're looked at instead of waiting on a fetch mid-render.
    // Sequential, not Promise.all - fetchBanners() does a read-modify-write on
    // the same shared localStorage cache, and running them concurrently would
    // race (each reads the cache before the others have written back, so all
    // but the last write silently get lost).
    (async () => {
        for (const gid of CHALLENGE_GAMES) {
            await fetchBanners(gid);
            if (state.activeGame === gid) buildDashboard();
        }
    })();
    setInterval(updateLiveText, 1000);
    startSyncLoop();
    refreshPushSchedule();
}

initApp();
