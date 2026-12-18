// Bundle the server into a single ESM file so the runtime image needs no node_modules.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/server.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  minify: true,
  sourcemap: false,
  legalComments: "none",
  // Optional native accelerators of the `ws` package; it works without them.
  external: ["bufferutil", "utf-8-validate"],
  // Bundled CommonJS dependencies may call require(); provide it in ESM.
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  logLevel: "info",
});
