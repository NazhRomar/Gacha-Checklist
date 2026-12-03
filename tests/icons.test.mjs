import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ICONS, icon } from "../lib/icons.js";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

// lib/icons.js only holds the icons listed in scripts/vendor-assets.mjs, so
// a name used in the app but missing there would throw at render time.
test("every icon the app uses is vendored", () => {
    const used = new Set([
        ...[...read("script.js").matchAll(/svgIcon\("([a-z0-9-]+)"/g)].map(m => m[1]),
        ...Object.values({ upcoming: "hourglass", live: "clock", ended: "circle-check" }),
        ...[...read("index.html").matchAll(/data-icon="([a-z0-9-]+)"/g)].map(m => m[1]),
    ]);
    assert.ok(used.size > 5, "found the icon names in the source");
    for (const name of used) assert.ok(ICONS[name], `missing icon: ${name}`);
});

test("icon() renders a decorative, currentColor SVG", () => {
    const svg = icon("check", "extra");
    assert.match(svg, /^<svg class="icon icon-check extra"/);
    assert.match(svg, /aria-hidden="true"/);
    assert.match(svg, /stroke="currentColor"/);
    assert.throws(() => icon("no-such-icon"), /Unknown icon/);
});
