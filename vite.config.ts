import { isAbsolute, relative, sep } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vite-plus";
import { licenses } from "./scripts/licenses.ts";
import { buildKernel, moonDir } from "./scripts/moon.ts";
import { pwa } from "./scripts/pwa.ts";

function kernel(): Plugin {
  return {
    name: "atools:kernel",
    buildStart() {
      buildKernel();
    },
    configureServer(server) {
      server.watcher.add(moonDir);
    },
    hotUpdate({ file }) {
      const path = relative(moonDir, file);
      if (this.environment.name !== "client" ||
          path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) ||
          !/\.(mbt|mod|pkg)$/.test(path)) return;
      buildKernel();
      this.environment.hot.send({ type: "full-reload" });
      return [];
    },
  };
}

const notices = licenses();

export default defineConfig({
  root: "app",
  base: "./",
  plugins: [kernel(), react(), notices.app, pwa()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
  optimizeDeps: { entries: ["index.html", "ui/pipeline.worker.ts"] },
  worker: { format: "es", plugins: () => [notices.worker()] },
  server: { watch: { ignored: ["**/moon/_build/**", "**/moon/.mooncakes/**"] } },
  test: { include: ["**/*.test.ts"] },
});
