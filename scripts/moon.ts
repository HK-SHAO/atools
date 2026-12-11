import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const moonDir = fileURLToPath(new URL("../moon", import.meta.url));
const artifact = join(moonDir, "_build/wasm/release/build/dsp.wasm");
const version = readFileSync(new URL("../.moon-version", import.meta.url), "utf8").trim();
const projectHome = join(fileURLToPath(new URL("../.cache/moon", import.meta.url)), version);

function runMoon(args: string[]): void {
  const exe = process.platform === "win32" ? "moon.exe" : "moon";
  const installed = join(homedir(), ".moon", "bin", exe);
  const moonHome = process.env.MOON_HOME ??
    (!process.env.MOON && existsSync(join(projectHome, "bin", exe)) ? projectHome : undefined);
  const command = process.env.MOON ?? (moonHome ? join(moonHome, "bin", exe) : exe);
  const run = (bin: string) => spawnSync(bin, args, {
    cwd: moonDir,
    env: moonHome ? { ...process.env, MOON_HOME: moonHome } : process.env,
    stdio: "inherit",
  });
  let result = run(command);
  const error = result.error as NodeJS.ErrnoException | undefined;
  if (command === exe && error?.code === "ENOENT" && existsSync(installed)) result = run(installed);
  if (result.error) throw new Error("Install MoonBit or set MOON to the compiler path", { cause: result.error });
  if (result.status !== 0) throw new Error(`MoonBit ${args[0]} failed (${result.signal ?? result.status})`);
}

export function buildKernel(): void {
  runMoon(["build", "--release", "--deny-warn", "--target", "wasm"]);
}

let bytes: Uint8Array<ArrayBuffer> | undefined;

export function readWasm(): Uint8Array<ArrayBuffer> {
  return (bytes ??= readFileSync(artifact));
}

export function compileWasm(): Uint8Array<ArrayBuffer> {
  if (bytes) return bytes;
  buildKernel();
  return readWasm();
}

if (import.meta.main) runMoon(process.argv.slice(2));
