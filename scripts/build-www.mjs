// Copies the website's files into www/ - the folder Capacitor bundles into
// the Android app. The website itself is still served straight from the
// repo root by GitHub Pages; this only produces the app's copy.
//
// Everything the page needs (font, icons, styles) is already local, so the
// only difference from the website is the Capacitor runtime script.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "www");

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "vendor"), { recursive: true });

for (const file of ["script.js", "data.js", "styles.css", "manifest.json"]) {
    cpSync(join(root, file), join(out, file));
}
for (const dir of ["images", "lib", "fonts"]) {
    cpSync(join(root, dir), join(out, dir), { recursive: true });
}

// Capacitor's core runtime (window.Capacitor.registerPlugin) - the app has
// no bundler, so it's loaded as a plain script ahead of script.js.
cpSync(
    join(root, "node_modules/@capacitor/core/dist/capacitor.js"),
    join(out, "vendor/capacitor.js"),
);

const appScript = `<script type="module" src="script.js"></script>`;
let html = readFileSync(join(root, "index.html"), "utf8");
if (!html.includes(appScript)) {
    throw new Error("build-www: index.html no longer has the script tag this script rewrites - update it here.");
}
html = html.replace(appScript, `<script src="vendor/capacitor.js"></script>\n    ${appScript}`);
writeFileSync(join(out, "index.html"), html);

console.log("Built www/");
