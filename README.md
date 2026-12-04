# Gacha Checklist

**Live app:** https://nazhromar.github.io/Gacha-Checklist/

A daily/weekly/monthly task checklist for Genshin Impact, Honkai Impact 3rd, Honkai: Star Rail, and Zenless Zone Zero. Installable as a PWA (works offline, add to home screen on mobile).

Any task can be shown or hidden per game in **Settings › Items**.

## Reminders

Turn them on in **Settings › Notifications**. Each reminder has its own switch:

- **Reset reminders**: Daily, Weekly (Mondays) and Monthly (the 1st). Each
  fires at the 04:00 reset, or at a set time that day if 04:00 is too early.
- **Your reminders** (up to 10): pick the days, then either a set time or
  **a random time in a window** (e.g. 12:00–22:00). The random time changes
  each day but stays put once picked. Each one can fire always, or only if
  less than 20% of your dailies are done.

On the website, reminders are sent by your own Sync Worker via Web Push (see
[sync-worker/README.md](sync-worker/README.md)). It holds the next 2 weeks of
reminders, topped up whenever you open the site. In the Android app they're
scheduled on the phone (below).

## Android app

The same code also ships as an Android app via [Capacitor](https://capacitorjs.com),
mainly for reliable notifications. The website keeps working exactly as before.
Both use the same Sync Worker, so with the same Worker URL + PIN they share one
checklist.

**Download:** grab the APK from the
[latest release](https://github.com/NazhRomar/Gacha-Checklist/releases/latest)
and open it on your phone (Android will ask you to allow installing apps from
your browser or file manager the first time).

In the app, reminders are scheduled **on the phone** (no Worker or Web Push
needed), 30 days ahead. An "only if dailies unfinished" reminder for today is
skipped once the progress this app knows about passes 20%. That includes
progress pulled in from other devices by Sync. Opening the app refreshes the
schedule. Unless Android's "Alarms & reminders" permission is allowed for the
app, a reminder may arrive a minute or so late.

### Build

Needs Node, JDK 21 and the Android SDK (Android Studio installs both).

```
npm install
npm run android:sync   # copies the site into www/ and then into the Android project
npm run android:open   # opens it in Android Studio - Run ▶ to install on a phone/emulator
```

Or `npm run android:apk` for a debug APK at
`android/app/build/outputs/apk/debug/app-debug.apk`.

Rerun `npm run android:sync` after changing any web file (`index.html`,
`script.js`, `styles.css`, `data.js`, `lib/`, `images/`). `www/` is generated,
so don't edit it directly.

**Task list changes don't need a new APK.** The app fetches `data.js` from the
website (in the background, when opened and when switched back to), keeps the
last good copy for offline use, and falls back to the copy built into the APK.
Push the change to `main` and phones pick it up on their next open. Two rules:

- Add new tasks at the **end** of a list. Checkmarks and hidden items are
  saved by position, so inserting one in the middle shifts them. Renaming a
  task in place is fine.
- A list the app can't use (a game added or removed, a task the code looks
  up by name gone, or a higher `DATA_FORMAT`) is ignored, and the app keeps
  the list it has. Bump `DATA_FORMAT` in `data.js` and `lib/game-data.js`
  together only when older apps couldn't handle the change; that one does
  need a new APK.

Changes to anything else (code, styles, icons) still need a new APK.

## Tests

The scheduling, reset-time and item logic lives in `lib/` (plain ES modules, no
DOM), with unit tests in `tests/` for it and for the Worker's send logic:

```
npm test
```

They use Node's built-in test runner, so there's nothing extra to install.

The font (`fonts/`) and icons (`lib/icons.js`, from [Lucide](https://lucide.dev))
are copied into the repo by `npm run vendor`, so the site needs no CDN and
works offline. Rerun it after updating `lucide-static` or the font package,
or after adding an icon name to `scripts/vendor-assets.mjs`.
`npm install` also turns on a **pre-push hook** (`.githooks/pre-push`) that runs
the tests and blocks the push if any fail. In an emergency,
`git push --no-verify` skips it once.

## Deploying changes

- **Website**: push to `main` (GitHub Pages). Bump `CACHE` in `sw.js` when you
  change any cached file, and add new files to its `PRECACHE_URLS`.
- **Worker**: if `sync-worker/worker.js` changed, run `wrangler deploy` from
  `sync-worker/` **before** pushing the site. A new site may send data an old
  Worker doesn't understand; a new Worker still accepts what old sites send.
