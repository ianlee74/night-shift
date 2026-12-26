import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve("src/main/index.ts"),
          host: resolve("src/host/index.ts"),
          bridge: resolve("src/bridge/main.ts"),
          cli: resolve("src/cli/index.ts"),
        },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve("src/preload/index.ts") },
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    build: { rollupOptions: { input: { index: resolve("src/renderer/index.html") } } },
    plugins: [
      react(),
      {
        // Only the dev server's page may open its reload socket.
        name: "dev-csp",
        apply: "serve",
        transformIndexHtml: (html: string) => html.replace("connect-src 'self'", "connect-src 'self' ws://localhost:*"),
      },
    ],
  },
});
