import { mixdown, type Decoded } from "./audio";
import { t } from "./i18n";

const DECODERS = {
  amr: () => import("@audio/decode-amr"),
  mp3: () => import("@audio/decode-mp3"),
  wav: () => import("@audio/decode-wav"),
  vorbis: () => import("@audio/decode-vorbis"),
  opus: () => import("@audio/decode-opus"),
  flac: () => import("@audio/decode-flac"),
};

type Engine = keyof typeof DECODERS;

const BY_FORMAT: Record<string, Engine[]> = {
  AMR: ["amr"],
  "OGG/Opus": ["opus", "vorbis"],
  OGG: ["vorbis", "opus"],
  FLAC: ["flac"],
  MP3: ["mp3"],
  WAV: ["wav"],
};

export async function decodeAudioFallback(bytes: Uint8Array, head: string): Promise<Decoded> {
  let cause: unknown;
  for (const engine of BY_FORMAT[head] ?? []) {
    let audio;
    try {
      const { default: decode } = await DECODERS[engine]();
      audio = await decode(bytes);
      if (!audio.channelData[0]?.length) throw new Error("Empty stream");
    } catch (error) {
      cause = error;
      continue;
    }
    return mixdown(audio.channelData, audio.sampleRate);
  }

  if (head === "AMR") throw new Error(t("errAudioAmr", { help: t("decodeHelp") }), { cause });
  throw new Error(t("errAudio", {
    head: head ? t("headDetected", { head }) : "",
    help: t("decodeHelp"),
  }), { cause });
}
