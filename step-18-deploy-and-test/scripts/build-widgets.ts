/**
 * npm run build:widgets
 *
 * Builds every widget folder (widgets/<name>/index.html) into
 * dist/widgets/<name>.html, one self-contained file each. The Worker bundles
 * those files as strings (src/widgets/resources.ts) and serves them as
 * ui://stockroom/<name>.<fingerprint>.html resources. dev, build, deploy and test run this
 * first, so the server never ships a stale or missing widget.
 */
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";

const root = resolve("widgets");
const out = resolve("dist/widgets");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const names = readdirSync(root).filter((name) => existsSync(resolve(root, name, "index.html")));
for (const name of names) {
  const tmp = resolve(out, `.${name}`);
  await build({
    configFile: resolve("vite.widgets.config.ts"),
    root: resolve(root, name),
    logLevel: "warn",
    build: { outDir: tmp },
  });
  renameSync(resolve(tmp, "index.html"), resolve(out, `${name}.html`));
  rmSync(tmp, { recursive: true, force: true });
  const kb = (statSync(resolve(out, `${name}.html`)).size / 1024).toFixed(1);
  console.log(`widget ${name}: dist/widgets/${name}.html (${kb} KB)`);
}
if (names.length === 0) console.log("No widgets yet (add widgets/<name>/index.html).");
