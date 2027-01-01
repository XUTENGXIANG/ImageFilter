<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="ImageFilter" width="96">
</p>

<h1 align="center">ImageFilter</h1>

<p align="center">
  <strong>Cull first. Import second.</strong>
</p>

<p align="center">
  A Windows culling and import tool for photographers. Browse straight from the card, rate with the keyboard, and copy only the keepers into Lightroom.
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/github/v/release/XUTENGXIANG/ImageFilter?sort=semver&amp;color=1f883d" alt="Latest release"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml/badge.svg" alt="Build status"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey" alt="Windows 10 and 11">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/XUTENGXIANG/ImageFilter" alt="License"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases"><img src="https://img.shields.io/github/downloads/XUTENGXIANG/ImageFilter/total" alt="Downloads"></a>
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><strong>Download</strong></a>
  ·
  <a href="https://tensyn.online">Website</a>
  ·
  <a href="https://tensyn.online/privacy">Privacy Policy</a>
  ·
  <a href="README.md">中文</a>
</p>

<p align="center">
  <a href="assets/screenshot-show.png"><img src="assets/screenshot-show.png" alt="ImageFilter main window" width="860"></a>
</p>

You come back from a shoot with thousands of RAW files on the card. Importing the whole card into Lightroom and culling there means the rejects take disk space, catalog space, and time.

ImageFilter moves the first pass before import. Preview files on the card, rate them with the keyboard, and let the app flag blur, blown highlights, and near-duplicate bursts. Then copy only the keepers. Ratings go into XMP sidecars, so they are already there when the folder reaches Lightroom.

Everything runs on your computer. No uploads, no account, no cloud catalog.

## Features

### Browse from the card, cull with the keyboard

Insert a memory card and it appears in the sidebar. Open a folder and start rating. There is no need to import photos into a separate catalog first.

- `J` to keep, `X` to reject, `1` to `5` for star ratings
- Arrow keys to move, `Enter` to open the viewer, `Space` to select
- RAW files open with the embedded preview first, then switch to the full decode when it is ready
- Thumbnails use the Windows thumbnail cache when available and fall back to embedded RAW previews
- Light, dark, and follow-system themes

<p align="center">
  <a href="assets/screenshot-light-main.png"><img src="assets/screenshot-light-main.png" alt="ImageFilter in the light theme" width="860"></a>
</p>

### Check focus at 1:1

Press `Z` in the viewer to zoom to actual pixels and drag around the frame. The toolbar shows the current zoom level.

Press `F` for focus peaking. Edges in focus are marked in red. Press `H` for highlight warnings. Overexposed areas blink so they are hard to miss. Both overlays can also be switched from the viewer toolbar.

<table>
  <tr>
    <td width="50%"><a href="assets/screenshot-F.png"><img src="assets/screenshot-F.png" alt="Focus peaking"></a></td>
    <td width="50%"><a href="assets/screenshot-H.png"><img src="assets/screenshot-H.png" alt="Highlight warnings"></a></td>
  </tr>
  <tr>
    <td align="center">Focus peaking (<code>F</code>)</td>
    <td align="center">Highlight warnings (<code>H</code>)</td>
  </tr>
</table>

### Automatic flags, your final call

ImageFilter flags blur, overexposure, underexposure, and near-duplicate bursts. In a group of similar frames, it marks the sharper one.

The detection uses calibrated heuristics. It is not a neural network, and it does not delete anything for you. The limits are plain enough: heavy high-ISO noise can hide blur, and sharp fog or snow scenes can be flagged by mistake. When a frame matters, check it at 1:1.

### Import and picks export

Import copies only the photos you kept. Files can be organized by date, camera, and sequence number. When the job finishes, a report lists what was imported, skipped, and failed.

Picks export copies photos at or above a chosen star rating, with their XMP sidecars. It is a quick way to prepare a first selection for a client without digging through the original folder again.

The file-safety rules do not change:

- There is no delete feature
- Import and export copy files and never overwrite existing ones
- Name clashes are renamed or skipped
- Copies are verified with MD5 checksums
- Ratings are written to XMP sidecars, not into the originals
- Files on the memory card are left untouched

### Mobile companion

The Android companion connects to the desktop app over your local network. Enable it under **Settings → Mobile Companion**, then pair by QR code or pairing code.

Swipe to cull, set star ratings, pinch to zoom, and double-tap to magnify. Decisions sync back to the desktop app and are written to XMP sidecars. The service is off by default and listens only on the local network. Pairing tokens stay on your devices.

### Settings and maintenance

Settings are grouped into General, Appearance, Browsing and Culling, Import and Handoff, Mobile Companion, Help, and About. They cover cache usage and cleanup, performance levels, import rules, shortcut remapping, settings backup and restore, reduced motion, and high contrast.

ImageFilter checks GitHub for new versions. Logs stay on your computer and can be opened from **Settings → About**. Attach one to a bug report and the problem is usually much easier to trace.

## Download

ImageFilter runs on Windows 10 and Windows 11. Get the latest build from [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases/latest), or use the [official download page](https://tensyn.online/#download).

| File | Description |
| --- | --- |
| `ImageFilter_x64-setup.exe` | Windows installer, recommended |
| `ImageFilter_x64_zh-CN.msi` | Windows MSI installer |
| Android APK | Mobile companion for use with the desktop app |

> **Seeing "Windows protected your PC"?**
>
> The installer is currently unsigned, so SmartScreen shows a warning. Click "More info", then "Run anyway". The source code is public in this repository, and you can inspect it or build the app yourself.

macOS builds are included with releases, but they have not been fully verified on real hardware. Windows is the supported platform for daily use.

## Quick start

1. Insert an SD card or connect a camera. The device appears in the sidebar.
2. Open a photo folder and cull with `J`, `X`, and `1` to `5`. Double-click a photo to open it, then press `Z` to check focus.
3. Choose a destination folder at the bottom and start the import. Review the completion report when it finishes.
4. Add the imported folder to Lightroom. Star ratings are read from the XMP sidecars.

Import paths support templates:

| Variable | Meaning |
| --- | --- |
| `{date}` | Date taken |
| `{camera}` | Camera model |
| `{seq}` | Sequence number |
| `{original}` | Original file name |
| `{ext}` | File extension |

For example, `{date}/{camera}/{seq}.{ext}` produces `2026-08-10/Sony_A7M4/0001.ARW`, with the rating stored in `0001.xmp` beside it.

## Screenshots

<table>
  <tr>
    <td width="50%"><a href="assets/screenshot-dark.png"><img src="assets/screenshot-dark.png" alt="ImageFilter dark theme"></a></td>
    <td width="50%"><a href="assets/screenshot-dark-lists.png"><img src="assets/screenshot-dark-lists.png" alt="ImageFilter dark list view"></a></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshot-ligh-lists.png"><img src="assets/screenshot-ligh-lists.png" alt="ImageFilter light list view"></a></td>
    <td width="50%"><a href="assets/screenshot-dark-lists-mini.png"><img src="assets/screenshot-dark-lists-mini.png" alt="ImageFilter compact view"></a></td>
  </tr>
</table>

## Supported formats

| Type | Formats |
| --- | --- |
| RAW | Sony ARW, Canon CR2 / CR3, Nikon NEF, Fujifilm RAF, Olympus ORF, Panasonic RW2, Pentax PEF, Samsung SRW, DNG |
| DNG | Including JPEG XL-compressed DNG files from Lightroom HDR and panorama merges |
| Images | JPG, PNG, TIFF, WebP, HEIC / HEIF, GIF, BMP |
| Video | MP4, MOV, AVI, MKV for browsing and import |

## Keyboard shortcuts

Press `?` or `F1` in the app to open the full guide under **Settings → Help**. The shortcuts used most often are:

| Key | Action |
| --- | --- |
| `J` / `X` | Keep (3 stars) / reject (0 stars) |
| `1` to `5` | Star rating |
| Arrow keys | Move in the grid; previous and next photo in the viewer |
| `Enter` / `Space` | Open viewer / select |
| `Ctrl+A` | Select all visible photos |
| `Z` | 1:1 zoom / fit to window |
| `F` / `H` | Focus peaking / highlight warnings |
| `+` / `-` / `0` | Zoom in / zoom out / reset view |
| `R` / `Shift+R` | Rotate |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+,` | Open settings |
| `?` / `F1` | Help |

Some shortcuts can be remapped in Settings. The app warns you if a new binding conflicts with an existing one.

## FAQ

### Can ImageFilter delete or damage my photos?

No. There is no delete feature. Import and export only copy files, existing files are never overwritten, and copies are MD5-verified. Ratings go into XMP sidecars. Originals and files on the card are not modified.

### How does it fit into a Lightroom workflow?

Ratings are stored in XMP sidecars. Add the imported folder to Lightroom and the stars are already there. The Windows app also includes a Lightroom handoff helper.

### How accurate is blur and duplicate detection?

It is built for a first pass, not for final decisions. High-ISO noise, fog, and snow can all affect the result. Check important frames at 1:1 before rejecting them.

### Are my photos uploaded anywhere?

No. Browsing, detection, import, and export all run locally. Update checks only read version information from GitHub. The mobile companion talks to the desktop app over your local network. See the [Privacy Policy](https://tensyn.online/privacy) for details.

### Why does Windows warn me during installation?

The Windows installer is currently unsigned, and SmartScreen warns about unsigned installers. Click "More info" and then "Run anyway", or build the app from source.

### What about macOS and mobile?

Windows comes first. macOS builds are not fully verified on real hardware. The Android companion connects to the desktop app over the local network for swipe culling and star ratings.

## Development

Requirements: Node.js 20 or later, stable Rust, and MSVC Build Tools.

```bash
git clone https://github.com/XUTENGXIANG/ImageFilter.git
cd ImageFilter
npm install
npx tauri dev
npx tauri build
```

Build output goes to `src-tauri/target/release/bundle/`.

The stack is Tauri 2, React 19, TypeScript, and Rust. RAW decoding uses open-source libraries including rawler. Import history is stored in SQLite.

Before contributing, read the [handoff guide](docs/ImageFilter-交接与上手.md). See the [documentation index](docs/README.md) and [release notes](docs/ImageFilter-更新说明.md) for more detail.

## Feedback

Report bugs, suggest features, or request camera-format support in [Issues](https://github.com/XUTENGXIANG/ImageFilter/issues). The app version, Windows version, camera model, and steps to reproduce the problem help a great deal.

If ImageFilter fits your workflow, a Star helps other photographers find it. Notes from real shoots are welcome too.

ImageFilter builds on Tauri, rawler, jxl, and other open-source projects. Thanks to their maintainers.

## Code signing

Installers are **currently unsigned**. Windows installers are not code-signed, so SmartScreen will warn during installation. Click "More info → Run anyway" to continue.

## License

ImageFilter is licensed under **AGPL-3.0-or-later**. See [LICENSE](LICENSE) for the full text and [NOTICE](NOTICE) for third-party notices.

You may use, modify, and distribute the software. Distributions must include the complete source code, and derivative works must remain under the AGPL. If you modify the software and let users interact with it over a network, you must also provide the source. The software is provided "as is", without warranty.

Copyright holder: **XUTENGXIANG** (2026).

Releases up to and including v1.3.0 were published under the MIT License. That grant remains valid for people who received those releases. The text is archived at [`docs/archive/LICENSE-MIT-1.3.0.txt`](docs/archive/LICENSE-MIT-1.3.0.txt). Later releases are AGPL-3.0-or-later only.

Source code: <https://github.com/XUTENGXIANG/ImageFilter>
