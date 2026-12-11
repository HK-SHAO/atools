import { beforeAll, describe, expect, test } from "vite-plus/test";
import { readWasm } from "../../scripts/moon";
import { createKernelHost, loadDsp, openJob, openSlot, type Dsp } from "./dsp";

describe("kernel handshake and memory access", () => {
  let dsp: Dsp;
  beforeAll(async () => {
    dsp = await loadDsp(readWasm());
  });

  test("memory.grow drops the old view, but slicing from the current buffer still lands on the same cell", () => {
    const { kernel } = dsp;
    const job = openJob(dsp, 64, 32);
    try {
      const before = job.d();
      for (let i = 0; i < 8; i++) before[i] = 111 + i;
      const pages0 = kernel.memory.buffer.byteLength;

      const hog = [0, 1, 2].map(() => openJob(dsp, 1 << 22, 1 << 20));
      expect(kernel.memory.buffer.byteLength).toBeGreaterThan(pages0);
      expect(before.byteLength).toBe(0);

      const after = job.d();
      expect(Array.from(after.subarray(0, 8))).toEqual([111, 112, 113, 114, 115, 116, 117, 118]);
      for (const h of hog) h.close();
    } finally {
      job.close();
    }
  });

  test("a closed work area cannot access or release the next owner of its handle", () => {
    const first = openJob(dsp, 8, 8);
    first.close();
    const second = openJob(dsp, 8, 8);
    try {
      expect(second.handle).toBe(first.handle);
      first.close();
      expect(() => first.d()).toThrow();
      expect(() => first.b()).toThrow();
      expect(second.d()).toHaveLength(8);
      expect(second.b()).toHaveLength(8);
    } finally {
      second.close();
    }
  });

  test("closed FFT slots cannot access a reused workspace", () => {
    const first = openSlot(dsp, 256);
    const id = first.id;
    first.close();
    const next = openSlot(dsp, 256);
    try {
      expect(next.id).toBe(id);
      first.close();
      expect(() => first.id).toThrow();
      expect(() => first.mem()).toThrow();
      expect(next.mem().length).toBeGreaterThan(256);
    } finally {
      next.close();
    }
  });

  test("borrowing job memory does not retain allocations past close", async () => {
    const fresh = await loadDsp(readWasm());
    const run = (words: number, bytes: number): void => {
      const job = openJob(fresh, words, bytes);
      try {
        expect(job.d()).toHaveLength(words);
        expect(job.b()).toHaveLength(bytes);
      } finally {
        job.close();
      }
    };
    for (const [words, bytes] of [[1 << 19, 0], [0, 1 << 22]] as const) {
      run(words, bytes);
      const peak = fresh.kernel.memory.buffer.byteLength;
      for (let i = 0; i < 6; i++) run(words, bytes);
      expect(fresh.kernel.memory.buffer.byteLength).toBe(peak);
    }
    expect(fresh.kernel.dsp_job_live()).toBe(0);
  });
});

describe("kernel startup paths", () => {
  test("repeated calls share one load, and kernelReady really waits until it is attached", async () => {
    const host = createKernelHost();
    const first = host.start(readWasm());
    expect(host.start(readWasm())).toBe(first);
    await host.ready();
    expect(host.must()).toBe(await first);
  });

  test("a failed load does not poison the next start", async () => {
    const host = createKernelHost();
    await expect(host.start(new Uint8Array())).rejects.toThrow();
    const recovered = await host.start(readWasm());
    expect(host.must()).toBe(recovered);
  });
});
