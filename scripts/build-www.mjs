// Copies the website's files into www/ - the folder Capacitor bundles into
// the Android app. The website itself is still served straight from the
// repo root by GitHub Pages; this only produces the app's copy.
//
// One difference from the website: Bootstrap is bundled locally instead of
// loaded from the CDN, since the app doesn't use the service worker's
// offline cache and would otherwise lose its layout when offline.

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
cpSync(join(root, "images"), join(out, "images"), { recursive: true });
cpSync(join(root, "lib"), join(out, "lib"), { recursive: true });
cpSync(
    join(root, "node_modules/bootstrap/dist/css/bootstrap.min.css"),
    join(out, "vendor/bootstrap.min.css"),
);

// Capacitor's core runtime (window.Capacitor.registerPlugin) - the app has
// no bundler, so it's loaded as a plain script ahead of script.js.
cpSync(
    join(root, "node_modules/@capacitor/core/dist/capacitor.js"),
    join(out, "vendor/capacitor.js"),
);

const cdnBootstrap = /https:\/\/cdn\.jsdelivr\.net\/npm\/bootstrap@[^"]+\/bootstrap\.min\.css/;
const appScript = `<script type="module" src="script.js"></script>`;
let html = readFileSync(join(root, "index.html"), "utf8");
if (!cdnBootstrap.test(html) || !html.includes(appScript)) {
    throw new Error("build-www: index.html no longer matches what this script rewrites - update the patterns here.");
}
html = html
    .replace(cdnBootstrap, "vendor/bootstrap.min.css")
    .replace(appScript, `<script src="vendor/capacitor.js"></script>\n    ${appScript}`);
writeFileSync(join(out, "index.html"), html);

console.log("Built www/");
