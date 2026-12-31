import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
export default defineConfig({
  plugins: [
    nodePolyfills({
      include: [
        "buffer",
        "process",
        "stream",
        "events",
        "util",
        "assert",
        "crypto",
        "path",
        "string_decoder",
      ],
    }),
  ],
  build: { target: "es2022" },
});
