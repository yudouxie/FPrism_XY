# FPrism XY

[中文](#中文) | [English](#english)

---

## 中文

**FPrism XY** 是 [foobar2000](https://www.foobar2000.org/) 的 WebView2 主题，运行在 [foo_ui_webview2](https://github.com/Nereafantasia) 插件上。

本主题基于 **FPrism WUI**（[henanzheng/FPrism_WUI](https://github.com/henanzheng/FPrism_WUI)，Cloud@2210 版本）修改而来，已征得原作者同意。作者：@yudouxie + AI。

### 主要特点

- 八种正在播放布局：经典 / 侧栏 / 沉浸 / 歌词 / 旋转 CD / 星光频谱 / 极简大字 / 山脉频谱；
- 媒体库浏览：专辑 / 艺术家 / 流派 / 文件夹；列表可展开看曲目；双击发送到当前播放列表并播放，右键可创建智能列表；
- 对“整轨 + CUE”“单曲文件 + CUE”的重复条目自动过滤（可在设置里关闭）；
- 播放列表（虚拟滚动、专辑分组、网格视图）、播放队列、全局搜索、曲目搜索；
- 歌词显示（悬浮歌词、桌面歌词需另装 ESLyric 组件）、视频播放；
- 中、英、日、韩等多语言界面；
- 详细的播放 / 界面 / 频谱设置。

完整改动见 [Upgrade Log.txt](Upgrade%20Log.txt)。

### 适合大量本地音乐

如果你的音乐主要存在本地硬盘或 NAS 上、且数量很大，这个主题会特别适合你。本主题的重点除颜值外，放在了媒体库与列表对曲库的组织与呈现上：

- **媒体库**：按专辑 / 艺术家 / 流派 / 文件夹四种方式浏览，列表可展开看曲目，文件夹视图按真实目录结构显示；
- **搜索**：曲库搜索支持关键词和 foobar2000 查询语法，文件夹视图里命中的目录自动展开，并带“全部展开 / 全部折叠”；
- **两种视图**：播放列表有方格视图（专辑封面墙）和列表视图（专辑分组，可折叠），大列表使用虚拟滚动；
- **整轨 + CUE**：自动处理同一张唱片的整轨与分轨、外部 CUE 与内嵌 CUE 重复的问题，实际加入的曲目比应有的少时会提示，标签信息还没读取的曲目也会提示读取方法；
- **库检查**：媒体库工具栏的按钮会列出库里标签信息还没读取的 CUE 和音频文件，方便你找出有问题的文件。

### 截图

| | |
|---|---|
| ![媒体库：文件夹视图与搜索](docs/screenshots/01-library-folder-search.png) | ![播放列表：方格视图](docs/screenshots/02-playlist-grid.png) |
| ![播放列表：列表视图](docs/screenshots/03-playlist-list.png) | ![正在播放：歌词布局](docs/screenshots/04-now-playing-lyrics.png) |
| ![正在播放：星光频谱布局](docs/screenshots/05-now-playing-spectrum.png) | ![曲目搜索](docs/screenshots/06-track-search.png) |
| ![主题设置（英文界面）](docs/screenshots/07-settings-english.png) | |

### 安装

1. 安装 foobar2000 与 foo_ui_webview2 插件（需要 **2.3.0 或更高版本**）；
2. 把本仓库的内容放进 foobar2000 配置目录下的 `webview-ui\Fprism_XY\`（例如 `%APPDATA%\foobar2000-v2\webview-ui\Fprism_XY\`）；
3. 在 foobar2000 里选择 WebView2 UI，并选中本主题。

测试环境：Windows，foobar2000 v2.26.4 preview。

### 许可与致谢

原作品 FPrism WUI 的说明文档（原作者所写，未改动）：[中文](docs/FPrism_WUI_README_CN.md) · [English](docs/FPrism_WUI_README_EN.md)。

- 本主题基于 FPrism WUI 修改。FPrism WUI 的 README 说明：个人兴趣项目，非商业使用、分享、修改均免费，但须保留原作者署名；商业使用需事先取得许可；按“现状”提供；其中从 Folia 移植的部分仍适用 AGPL-3.0。本主题沿用同样的条件，**仅限非商业使用，请保留原作者署名**；
- 原 FPrism WUI 中从 Folia 移植的歌词布局（布局 8）已在 v1.60 移除，本仓库不包含 Folia 的代码；
- 感谢 FPrism WUI 的作者 henanzheng；
- 感谢 @Asion 提供指导和交流窝点（QQ 群 11675361）；
- 感谢 foo_ui_webview2 及其 Default Theme 的开发者 @Nereafantasia（QQ 群 1040182867）。
- 使用的第三方文件：`js/opencc-full.js`（OpenCC JS，用于简繁转换）、`js/foo-webview-sdk/bridge.global.js`（foo_ui_webview2 的 JS SDK），版权与许可归各自作者所有。

---

## English

**FPrism XY** is a WebView2 theme for [foobar2000](https://www.foobar2000.org/), running on the foo_ui_webview2 component.

It is a modified version of **FPrism WUI** ([henanzheng/FPrism_WUI](https://github.com/henanzheng/FPrism_WUI), Cloud@2210), published with the original author's consent. Author: @yudouxie + AI.

### Highlights

- Eight Now Playing layouts: Classic / Sidebar / Immersive / Lyrics / Rotating CD / Starlight spectrum / Minimal large text / Mountain spectrum;
- Media library browsing by album / artist / genre / folder; lists expand to show tracks; double-click sends to the current playlist and plays, right-click creates an autoplaylist;
- Automatic filtering of "whole file + CUE" and "single-track files + CUE" duplicates (can be switched off in Settings);
- Playlist (virtual scrolling, album grouping, grid view), playback queue, global search and track search;
- Lyrics (floating and desktop lyrics need the ESLyric component) and video playback;
- Multi-language UI (Chinese, English, Japanese, Korean and more);
- Detailed playback / interface / spectrum settings.

See [Upgrade Log.txt](Upgrade%20Log.txt) for the full change history.

### Built for large local libraries

If your music lives mostly on a local drive or NAS and there is a lot of it, this theme is a particularly good fit. Besides its looks, its focus is on how the library and the playlist organize and present a large collection:

- **Library**: browse by album / artist / genre / folder; lists expand to show tracks; the folder view follows the real directory structure;
- **Search**: library search accepts keywords and foobar2000 query syntax; matching folders expand automatically in the folder view, with Expand all / Collapse all;
- **Two views**: the playlist has a grid view (cover wall) and a list view (album groups, collapsible), with virtual scrolling for big lists;
- **Whole file + CUE**: duplicates between whole-album files and split tracks, or external and embedded CUE, are handled automatically; a warning appears if fewer tracks than expected are added, and tracks whose tags have not been read yet come with a hint on how to read them;
- **Library check**: a button in the library toolbar lists the CUE and audio files whose tags have not been read yet, so you can find problem files.

### Screenshots

| | |
|---|---|
| ![Library: folder view with search](docs/screenshots/01-library-folder-search.png) | ![Playlist: grid view](docs/screenshots/02-playlist-grid.png) |
| ![Playlist: list view](docs/screenshots/03-playlist-list.png) | ![Now Playing: lyrics layout](docs/screenshots/04-now-playing-lyrics.png) |
| ![Now Playing: starlight spectrum layout](docs/screenshots/05-now-playing-spectrum.png) | ![Track search](docs/screenshots/06-track-search.png) |
| ![Theme settings (English UI)](docs/screenshots/07-settings-english.png) | |

### Installation

1. Install foobar2000 and the foo_ui_webview2 component (**version 2.3.0 or later**);
2. Put the contents of this repository into `webview-ui\Fprism_XY\` under your foobar2000 profile folder (for example `%APPDATA%\foobar2000-v2\webview-ui\Fprism_XY\`);
3. Choose WebView2 UI in foobar2000 and select this theme.

Tested on: Windows, foobar2000 v2.26.4 preview.

### License and credits

The original FPrism WUI documentation (by the original author, unmodified): [中文](docs/FPrism_WUI_README_CN.md) · [English](docs/FPrism_WUI_README_EN.md).

- This theme is based on FPrism WUI. Its README states: a personal hobby project; free non-commercial use, sharing and modification as long as the original credits stay intact; commercial use needs prior permission; provided "as is"; parts ported from Folia remain under AGPL-3.0. This theme keeps the same terms: **non-commercial use only, and please keep the original credits**;
- The Folia-derived lyric layout (layout 8) of the original FPrism WUI was removed in v1.60; this repository contains no Folia code;
- Thanks to henanzheng, author of FPrism WUI;
- Thanks to @Asion for guidance and a place to talk (QQ group 11675361);
- Thanks to @Nereafantasia, developer of foo_ui_webview2 and its Default Theme (QQ group 1040182867).
- Third-party files included: `js/opencc-full.js` (OpenCC JS, for Simplified/Traditional conversion) and `js/foo-webview-sdk/bridge.global.js` (the foo_ui_webview2 JS SDK); copyright and licences belong to their respective authors.
