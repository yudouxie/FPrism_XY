# FPrism — foobar2000 WebView2 Theme

A theme for **foobar2000** running on **foo_ui_webview2**.

![version](https://img.shields.io/badge/version-v410--8--2-blue)
![license](https://img.shields.io/badge/license-see%20README-lightgrey)

> 2026-09-15　Theme: v410-8-2

## Features

- **8 Now Playing layouts** — double-click for fullscreen, scroll the mouse wheel to switch
- **Lyrics** — auto-download, line-by-line with a simulated word-by-word (karaoke) effect; supports embedded lyrics, external same-name `.lrc`, and `.xml`
- **Media Library** — search by title, artist, album, filename, extension type, and more
- **Playlist** — drag & drop to add tracks, grid mode, playlist manager at the top-right
- **Playback Queue** — lightweight consumable queue
- **Global search**
- **Artist bio** — downloadable text and images (local sources + last.fm)
- **Background effects** — colour presets at the top-right, more options in the sidebar
- **Cloud library** — fetch online tracks, covers and lyrics
- **Chinese / English UI**

## Tested on

| Component | Version |
| --- | --- |
| foobar2000 | x64 v2.25.10 (portable) |
| foo_ui_webview2 | 1.13.0 |
| foo_uie_eslyric | v1.0.6.8 |

## Requirements

- **foobar2000** — https://www.foobar2000.org/windows
- **foo_ui_webview2 1.13.0** — https://github.com/NereaFantasia/foo_ui_webview2
- **foo_uie_eslyric v1.0.6.8** — https://github.com/ESLyric/release

## Installation

1. Install foobar2000 (portable install was used for testing), then install **foo_ui_webview2-1.13.0** and **foo_uie_eslyric_v1.0.6.8**.
2. Download **FPrism_WU** and extract it. Copy the **FPrism_WUI** folder to:

   ```
   foobar2000\profile\webview-ui\
   ```

3. Start foobar2000 and select **Webview2 UI**. Press **Ctrl+P** to open Preferences and follow the screenshot below — **make sure you click once on step 3**:

   ![settings](docs/settings.png)

## Usage Terms

No formal license is applied to this repository. In plain words:

- This is a **personal hobby project**, free to use.
- You may **use, share and modify** it **for non-commercial purposes only**.
- **The original credits must be kept intact.**
- Commercial use — selling it, bundling it into a paid product, or offering it inside a paid service — requires prior permission.
- Provided **as is**, without warranty of any kind.

Questions about usage, or need a commercial license? Open an issue.

## Credits

- **Lyric effect styles (layout 8)** — ported from [Folia](https://github.com/chthollyphile/folia-major), licensed under **AGPL-3.0**. Those files are not covered by the terms above and remain under AGPL-3.0. Huge thanks for sharing such beautiful work.
- **Playlist grid mode** — design inspired by the **EOLE** theme, reimplemented from scratch.
- **foo_ui_webview2** by NereaFantasia (main component GPL-3.0-or-later, TypeScript SDK MIT).
- **eslyric** — https://github.com/ESLyric/release

## Changelog (v410-8-2)

1. Layout refinements. These reflect my own taste; the guiding principle is *simple and clean*.
2. Added **background colour presets** — the button sits at the top-right. For more customised schemes: sidebar → **Settings → Background Effects**.
3. Completed the usual **Media Library** features. Search by title, artist, album, filename, extension type, etc. With *CUE + single-file album image*, only the list items are shown.
4. Completed the **Playlist**. Drag & drop to add tracks. I'm a big fan of the **EOLE** theme, so grid mode borrows its look and behaviour — thanks for that! Playlists are managed from the top-right. With *CUE + single-file album image*, only the list items are shown.
5. Improved the **Playback Queue**. A consumable list with no persistence, kept fairly simple.
6. Improved **global search**.
7. The **artist bio** panel can now download text and images, from local sources as well as last.fm — though results are not guaranteed outside my region.
8. **Major update:** the Now Playing page now has **8 layouts**. Double-click for fullscreen, scroll the mouse wheel to switch, and lyrics can be downloaded automatically. Line-by-line lyrics are rendered with a simulated word-by-word effect; embedded lyrics, external same-name `.lrc`, and `.xml` lyrics are all supported. For **split tracks**, downloaded lyrics are stored embedded; for **single-file album images**, they are saved next to the audio file as `number. title.lrc`.
9. **Major update:** added a **cloud library** that pulls online tracks, cover art and lyrics for foobar2000. Note this is a region-specific feature and the related files are **not** bundled in this package.

## Notes

The feature set has long outgrown the original plan, and after **657 versions** the code has gotten a bit messy — please bear with it.

A **modular / zone-based layout** system is also in place now, but the modules themselves need contributions from the community.

Questions, bug reports and suggestions are welcome — just open an issue.
