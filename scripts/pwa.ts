import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { build, type Plugin } from "vite";

const nonRuntime = new Set(["_headers", "LICENSE", "THIRD_PARTY_LICENSES.md"]);

export function pwa(): Plugin {
  let source: string;
  let outDir: string;

  return {
    name: "atools:pwa",
    apply: "build",
    configResolved(config) {
      source = join(config.root, "sw.ts");
      outDir = resolve(config.root, config.build.outDir);
    },
    async writeBundle() {
      const names = (await readdir(outDir, { recursive: true, withFileTypes: true }))
        .filter(entry => entry.isFile())
        .map(entry => relative(outDir, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .filter(file => file !== "sw.js")
        .sort();
      const files = await Promise.all(names.map(async file => {
        const hash = createHash("sha256").update(await readFile(join(outDir, file))).digest("base64");
        return [file, `sha256-${hash}`] as const;
      }));
      const version = createHash("sha256").update(await readFile(source))
        .update(JSON.stringify(files)).digest("hex").slice(0, 24);

      await build({
        configFile: false,
        publicDir: false,
        define: {
          PRECACHE: JSON.stringify({
            version,
            files: files.filter(([file]) => !nonRuntime.has(file)),
          }),
        },
        build: {
          outDir,
          emptyOutDir: false,
          lib: { entry: source, name: "serviceWorker", formats: ["iife"], fileName: () => "sw.js" },
        },
      });
    },
  };
}
