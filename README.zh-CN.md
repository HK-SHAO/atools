# 留声 Spectrum

[![CI](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml/badge.svg)](https://github.com/HK-SHAO/atools/actions/workflows/ci.yml)

[打开留声](https://atools.shao.fun/) · [Agent 技能](#agent-技能) · [Mooncakes DSP 模块](https://mooncakes.io/docs/HK-SHAO/dsp) · [English](README.md)

把声音变成可分享的频谱图，也可以把图片还原成声音。文件只在本机处理，离线缓存就绪后无需联网。

[![留声的演示工作台，展示频谱图、PNG 设置和导出控件](docs/screenshot.webp)](https://atools.shao.fun/)

## 试试看

打开或拖入文件，也可以点「试用演示」在本机合成八音盒版《欢乐颂》。点「播放」试听，点击、轻触或拖动频谱，或者用方向键定位。

- **音频 → PNG。** 支持 WAV、MP3、FLAC、Ogg Vorbis、Opus、AMR、AAC，以及使用 AAC 或 ALAC 的 M4A。「紧凑」适合导出较小的 PNG，「保留相位」能更准确地还原声音。保留 PNG 原图可以留住相位信息。
- **视频 → PNG。** 直接打开 MP4、MOV、WebM 或 MKV，使用其中的主音轨。可用编解码器因浏览器而异。
- **图片 → WAV。** 打开 PNG、JPEG 或 WebP，即可试听并保存单声道 24 位 WAV。

## Agent 技能

将留声转换技能保存到 Agent 技能目录下的 `spectrum/SKILL.md`。可以让能操作浏览器的 Agent 把 `voice.wav` 转成保留相位的 PNG，再保存还原出的 WAV。[留声转换技能](https://atools.shao.fun/skills/spectrum/SKILL.md)

用生图提示词、参考图或独立离线脚本，从描述生成可导入的频谱图。[频谱生图技能](https://atools.shao.fun/skills/spectrum-image/SKILL.md)

## 本地开发

使用项目指定的 Node.js 和 pnpm 版本。安装脚本会在当前工作区配置 MoonBit。[构建与部署指南](docs/build.md)

```sh
git clone https://github.com/HK-SHAO/atools.git
cd atools
bash scripts/install-moon.sh
pnpm install --frozen-lockfile
pnpm dev
```

留声是静态 Web 应用，DSP 内核由 MoonBit 编译为 WebAssembly。频谱图格式有公开规范，方便其他工具独立实现读写。[工程架构](docs/architecture.md) · [图像格式规范](docs/format-spec.md) · [DSP 算法](docs/algorithms.md)

## 参与贡献

欢迎提交问题报告和拉取请求。安全漏洞请按安全政策私下报告。[贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [更新记录](CHANGELOG.md)

留声采用 GPL-3.0-only 许可证。[许可证](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
