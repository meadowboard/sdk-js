import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // Examples import the package by name; test them against the source.
    alias: { "@meadowboard/sdk": fileURLToPath(new URL("./src/index.ts", import.meta.url)) },
  },
});
