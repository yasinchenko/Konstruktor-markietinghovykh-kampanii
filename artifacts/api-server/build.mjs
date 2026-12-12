import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  platform: "node",
  bundle: true,
  format: "esm",
  outfile: "dist/index.mjs",
  sourcemap: true,
  external: [
    "@nestjs/*", "@prisma/client", "argon2", "reflect-metadata",
    "pino", "pino-http", "pino-pretty", "pg-native", "sharp",
  ],
  banner: {
    js: "import { createRequire as __workspaceCreateRequire } from 'node:module'; const require = __workspaceCreateRequire(import.meta.url);",
  },
});
