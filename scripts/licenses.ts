import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Plugin } from "vite";

const text = (file: string | URL): string => readFileSync(file, "utf8").trim();

function packageDir(moduleId: string): string | null {
  const marker = "/node_modules/";
  const start = moduleId.lastIndexOf(marker);
  if (start < 0 || moduleId.startsWith("\0")) return null;
  const segments = moduleId.slice(start + marker.length).split("/");
  return moduleId.slice(0, start + marker.length) + segments.slice(0, segments[0]?.startsWith("@") ? 2 : 1).join("/");
}

export function licenses(): { app: Plugin; worker: () => Plugin } {
  const entries = new Map<string, string>();
  const visited = new Set<string>();

  function addPackage(dir: string): void {
    const packageRoot = realpathSync(dir);
    if (visited.has(packageRoot)) return;
    visited.add(packageRoot);
    const manifest = join(packageRoot, "package.json");
    const { name, version, license, repository, dependencies } = JSON.parse(text(manifest)) as {
      name: string;
      version: string;
      license?: string;
      repository?: string | { url: string };
      dependencies?: Record<string, string>;
    };
    const url = (typeof repository === "string" ? repository : repository?.url)?.replace(/^git\+/, "");
    const files = readdirSync(packageRoot, { withFileTypes: true })
      .filter(file => file.isFile() && /^(licen[cs]e|copying|notice)(\.|$)/i.test(file.name))
      .map(file => file.name).sort();
    entries.set(`${name}@${version}`, [
      `## ${name} ${version}${license ? ` (${license})` : ""}`,
      url ? `[Source](${url.replace(/\.git$/, "")})` : "",
      ...files.map(file => text(join(packageRoot, file))),
    ].filter(Boolean).join("\n\n"));

    const require = createRequire(manifest);
    for (const name of Object.keys(dependencies ?? {})) {
      const dependency = require.resolve.paths(name)?.map(path => join(path, name))
        .find(path => existsSync(join(path, "package.json")));
      if (dependency) addPackage(dependency);
    }
  }

  const collect = (emit: boolean): Plugin => ({
    name: "atools:licenses",
    apply: "build",
    generateBundle(_, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue;
        for (const id of output.moduleIds) {
          const dir = packageDir(id);
          if (dir) addPackage(dir);
        }
      }
      if (!emit) return;
      const project = new URL("../LICENSE", import.meta.url);
      const embedded = new URL("../THIRD_PARTY_NOTICES.md", import.meta.url);
      this.emitFile({ type: "asset", fileName: "LICENSE", source: readFileSync(project) });
      this.emitFile({
        type: "asset",
        fileName: "THIRD_PARTY_LICENSES.md",
        source: ["# Third-party licenses", ...Array.from(entries.keys()).sort().map(key => entries.get(key)), text(embedded)].join("\n\n") + "\n",
      });
    },
  });

  return { app: collect(true), worker: () => collect(false) };
}
