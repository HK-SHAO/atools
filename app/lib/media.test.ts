import { readFile } from "node:fs/promises";
import { describe, expect, test, vi } from "vite-plus/test";
import { readMedia } from "./media";

async function fixture(name: string): Promise<Blob> {
  const bytes = await readFile(new URL(`../../fixtures/${name}`, import.meta.url));
  return new Blob([bytes]);
}

describe("media decoding without browser codecs", () => {
  for (const [name, length] of [
    ["tone.aac", 53_248], ["aac-lc.m4a", 66_150], ["he-aac.m4a", 66_150], ["alac.m4a", 66_150],
    ["tone-av.mp4", 44_100], ["tone-av.mov", 44_100], ["tone-av.mkv", 45_056],
  ] as const) {
    test(name, async () => {
      const result = await readMedia(await fixture(name));
      expect(result?.sr).toBe(44_100);
      expect(result?.pcm.some(sample => Math.abs(sample) > 0.1)).toBe(true);
      expect(result?.pcm.length).toBe(length);
    });
  }

  test("reports a video without an audio track", async () => {
    await expect(readMedia(await fixture("video-only.mp4"))).rejects.toThrow("This file has no audio track");
  });

  test("reads a large MP4 by byte ranges", async () => {
    const padding = new Blob([new Uint8Array(1 << 20)]);
    const box = new Uint8Array([0, 0, 0, 0, 0x66, 0x72, 0x65, 0x65]);
    const chunks = Array<Blob>(65).fill(padding);
    new DataView(box.buffer).setUint32(0, 65 * padding.size + box.length);
    const media = new Blob([await fixture("tone-av.mp4"), box, ...chunks]);
    const wholeRead = vi.spyOn(media, "arrayBuffer");
    expect((await readMedia(media))?.pcm.length).toBe(44_100);
    expect(wholeRead).not.toHaveBeenCalled();
  });
});
