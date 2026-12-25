import { build } from "esbuild";
import { rm } from "node:fs/promises";

await rm("dist/cli.js", { force: true });
await build({
  entryPoints: ["src/cli/index.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  banner: { js: "#!/usr/bin/env node" },
  sourcemap: false,
});
