import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export default defineConfig({
  resolve: {
    alias: {
      "@skladchina/api-client": path.join(root, "packages/api-client/src/index.ts"),
    },
  },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
});
