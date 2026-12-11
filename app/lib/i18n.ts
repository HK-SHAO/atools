export type Lang = "en" | "zh";

const en = {
  title: "Spectrum: sound ↔ image",
  brand: "Spectrum",

  about: "About",
  agentSkill: "Agent Skill",
  clear: "Clear",
  demo: "Try demo",
  demoTitle: "Ode to Joy",
  cancel: "Cancel",

  dropLead: "Turn sound into an image. Or back.",
  dropPrivacy: "Open or drop audio, video, or an image. Files stay on this device.",
  pickFile: "Open file",

  aboutSummary: "Keep the original PNG for the closest audio reconstruction.",
  credit: "{name} created by",
  source: "Source",
  dspPackage: "DSP package",
  licenses: "Licenses",
  close: "Close",

  play: "Play",
  pause: "Pause",

  storeCompact: "Compact PNG",
  storeExact: "PNG with phase",
  readDegraded: "Image edits may affect playback.",
  sampleRate: "Sample rate",
  lossLsd: "Spectral distance",
  correlation: "Corr.",
  snr: "SNR",
  imageVariant: "Image",
  selfCheck: "PNG intact",
  verifyDone: "PNG checked",
  saveImage: "Save PNG",
  saveAudio: "Save WAV",
  savingWav: "Preparing WAV",
  verify: "Verify PNG",
  verifying: "Verifying",
  rebuildPhase: "Refine audio",
  sourceAudio: "Source audio",
  timeline: "Playback position",
  quality: "Quality",
  ready: "{name} ready",

  settings: "PNG settings",
  advanced: "Advanced",
  mode: "PNG format",
  compact: "Compact",
  compactDetail: "Smaller file",
  exact: "Preserve phase",
  exactDetail: "Closer reconstruction",
  rateSource: "Source",
  depth: "Bit depth",
  window: "FFT window",
  band: "Bandwidth",
  bandFull: "Full",
  rangeFromAria: "Start (s)",
  rangeToAria: "End (s)",
  apply: "Apply",
  discardChanges: "Discard",

  stageConvert: "Updating PNG",
  stageRefine: "Refining audio",
  stageRestore: "Reconstructing audio",
  stageRead: "Opening file",
  stageDemo: "Generating demo",

  errConvert: "Conversion failed",
  errRange: "Choose a valid range within the audio",
  errPlay: "Couldn't play the audio",
  errSaveAudio: "Couldn't save the WAV",
  errAudit: "Couldn't verify the image",
  errRestore: "Restore failed",
  errFile: "Can't process this file",
  errDemo: "Couldn't generate the demo",
  errKernel: "The numeric kernel is not running",
  errKernelMessage: "The kernel message could not be parsed",
  errPipeline: "The pipeline failed",
  errEmptyFile: "This file is empty",
  errAudio: "Couldn't decode this audio{head}. {help}",
  errAudioAmr: "Couldn't decode this AMR audio. {help}",
  errAudioSize: "Audio files must be at most 64 MiB",
  errMediaSize: "Media containers must be at most 1 GiB",
  errNoAudioTrack: "This file has no audio track",
  errMediaCodec: "This audio track could not be decoded",
  errAudioDuration: "Decoded audio is too large. Trim the file and retry.",
  errAudioFormat: "Invalid WAV format",
  decodeHelp:
    "Try M4A, MP3, WAV, FLAC, Ogg, Opus, or AMR.",
  headDetected: " (detected {head})",
  errImage: "Image files must be at most 64 MiB",
  errImageDecode: "The image could not be read. Check the file and try again.",
  errImageDimensions: "Images must be at most 24 megapixels and 65,535 pixels per side",
  errImageGeometry: "The image dimensions differ too much from the recorded spectrum",
  errImageType: "Choose a PNG, JPEG, or WebP image",
  errTooLong: "Audio too long for one image: lower the rate or trim it",
  hintTrim: "Audio too long, keeping the first {keep} s",
  hintFit: "Audio of {secs} s exceeds the {want} limit of {ceiling} s, dropped to {sr}",
  hintGuessed: "Some image settings were inferred. Playback may differ from the original.",
  hintWeakPhase: "Some phase data was damaged.",
  hintNoPhase: "Phase data is unreadable. The audio will be reconstructed without it.",
  hintRefined: "Audio refined",

  case: "Original",
  caseLossy: "JPEG",
  caseHalf: "Half size",

  sep: "; ",
} as const;

export type Key = keyof typeof en;

const zh: Record<Key, string> = {
  title: "留声 SPECTRUM：声音与图像双向转换",
  brand: "留声",

  about: "关于",
  agentSkill: "Agent 技能",
  clear: "清空",
  demo: "试用演示",
  demoTitle: "欢乐颂",
  cancel: "取消",

  dropLead: "声音与图像，双向转换",
  dropPrivacy: "打开或拖入音频、视频或图片。文件只在本机处理。",
  pickFile: "打开文件",

  aboutSummary: "保留 PNG 原图，可以更准确地还原声音。",
  credit: "{name} 作者",
  source: "源代码",
  dspPackage: "DSP 模块",
  licenses: "第三方许可",
  close: "关闭",

  play: "播放",
  pause: "暂停",

  storeCompact: "紧凑 PNG",
  storeExact: "含相位 PNG",
  readDegraded: "图片编辑可能影响还原效果。",
  sampleRate: "采样率",
  lossLsd: "谱距离",
  correlation: "相关度",
  snr: "信噪比",
  imageVariant: "图片",
  selfCheck: "PNG 数据完整",
  verifyDone: "PNG 已验证",
  saveImage: "保存 PNG",
  saveAudio: "保存 WAV",
  savingWav: "正在准备 WAV",
  verify: "验证 PNG",
  verifying: "正在质检",
  rebuildPhase: "精修音频",
  sourceAudio: "原始音频",
  timeline: "播放进度",
  quality: "音质",
  ready: "{name} 已就绪",

  settings: "PNG 设置",
  advanced: "进阶参数",
  mode: "PNG 格式",
  compact: "紧凑",
  compactDetail: "文件更小",
  exact: "保留相位",
  exactDetail: "还原更准确",
  rateSource: "原始采样率",
  depth: "位深",
  window: "FFT 窗长",
  band: "频宽",
  bandFull: "全频",
  rangeFromAria: "起点（秒）",
  rangeToAria: "终点（秒）",
  apply: "应用",
  discardChanges: "放弃",

  stageConvert: "正在更新 PNG",
  stageRefine: "正在精修音频",
  stageRestore: "正在还原音频",
  stageRead: "正在打开文件",
  stageDemo: "正在生成演示音频",

  errConvert: "转换失败",
  errRange: "请选择音频范围内的有效区间",
  errPlay: "无法播放音频",
  errSaveAudio: "无法保存 WAV",
  errAudit: "无法验证图片",
  errRestore: "还原失败",
  errFile: "这个文件处理不了",
  errDemo: "演示音频生成失败",
  errKernel: "数值内核没能启动",
  errKernelMessage: "数值内核的消息解析失败",
  errPipeline: "数值流水线出错",
  errEmptyFile: "这是个空文件",
  errAudio: "解不出这段音频{head}。{help}",
  errAudioAmr: "解不出这段 AMR 音频。{help}",
  errAudioSize: "音频文件不能超过 64 MiB",
  errMediaSize: "音视频容器文件不能超过 1 GiB",
  errNoAudioTrack: "这个文件没有音轨",
  errMediaCodec: "无法解码这个音轨",
  errAudioDuration: "解码后的音频过大。请裁剪文件后重试。",
  errAudioFormat: "WAV 格式无效",
  decodeHelp: "可尝试 M4A、MP3、WAV、FLAC、Ogg、Opus 或 AMR。",
  headDetected: "（识别为 {head}）",
  errImage: "图片文件不能超过 64 MiB",
  errImageDecode: "无法读取图片，请检查文件后重试。",
  errImageDimensions: "图片不能超过 2400 万像素，单边不能超过 65,535 像素",
  errImageGeometry: "图片尺寸与记录的频谱参数差异过大",
  errImageType: "请选择 PNG、JPEG 或 WebP 图片",
  errTooLong: "音频太长，图放不下：调低采样率，或剪短一点",
  hintTrim: "音频太长，只保留前 {keep} 秒",
  hintFit: "音频 {secs} 秒超出 {want} 的上限 {ceiling} 秒，已降到 {sr}",
  hintGuessed: "已推断部分图片参数，播放效果可能与原音不同。",
  hintWeakPhase: "相位数据受损，精修音频可改善还原效果。",
  hintNoPhase: "相位数据无法读取，将用频谱还原声音。",
  hintRefined: "音频已精修",

  case: "原图",
  caseLossy: "有损",
  caseHalf: "半尺寸",

  sep: "；",
};

const DICT: Record<Lang, Record<Key, string>> = { en, zh };

export const strings = (lang: Lang): Record<Key, string> => DICT[lang];

export function pickLang(tags: readonly string[] = []): Lang {
  for (const tag of tags) {
    const preference = tag.split("-", 1)[0]?.toLowerCase();
    if (preference === "en" || preference === "zh") return preference;
  }
  return "en";
}

export const LANG: Lang = pickLang(
  typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]),
);

export const t = (key: Key, vars?: Record<string, string>): string => {
  const text = DICT[LANG][key];
  return vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole) : text;
};

export const applyHead = (lang: Lang = LANG): void => {
  document.documentElement.lang = lang;
  document.title = strings(lang).title;
};
