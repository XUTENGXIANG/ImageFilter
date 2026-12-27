<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="ImageFilter" width="96">
</p>

<h1 align="center">ImageFilter</h1>

<p align="center">
  <strong>Cull first, import second.</strong> Browse straight from the card, rate with the keyboard, and send only the keepers to Lightroom.
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/github/v/release/XUTENGXIANG/ImageFilter?sort=semver&amp;color=1f883d" alt="Release"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="#"><img src="https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey" alt="Platform"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/XUTENGXIANG/ImageFilter" alt="License"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/badge/download-latest-green" alt="Download"></a>
</p>

<p align="center">
  <a href="https://tensyn.online/#download"><img src="https://img.shields.io/badge/Website-tensyn.online-8b5cf6" alt="Website"></a>
  &nbsp;·&nbsp;
  <a href="README.md"><img src="https://img.shields.io/badge/%E4%B8%AD%E6%96%87-%E4%B8%AD%E6%96%87%E7%89%88-3b82f6" alt="中文"></a>
</p>

---

You come back from a shoot with thousands of RAW files on the card. The usual workflow imports the whole card into Lightroom first, then culls — rejects eating disk space, catalog size, and your time.

**ImageFilter culls before import**: preview straight from the card, rate and label with the keyboard, let blur and burst-duplicate detection flag the obvious rejects, then copy only the keepers to your destination folder. Ratings and color labels are written to XMP sidecars, so they are already there when you import into Lightroom.

Everything runs locally — photos never leave your machine. Free and open source.

<!-- 📸 Screenshot placeholder 1: main grid with real photos and ratings, dark theme, ≥1600px wide, save as assets/screenshot-main.jpg and replace the image below -->

<p align="center">
  <a href="assets/screenshot-light-grid.jpg"><img src="assets/screenshot-light-grid.jpg" alt="ImageFilter main window" width="820"></a>
</p>

## Why ImageFilter

- **Browse from the card, no import first** — cards are detected the moment you insert them, thumbnails appear in seconds
- **Keyboard-first culling** — `J` keep, `X` reject, `1`–`5` stars, one-key color labels; the same muscle memory as Lightroom
- **1:1 focus check** — press `Z` in the viewer to zoom to actual pixels and drag around; toolbar button and live zoom percentage included
- **Blur / exposure / duplicate detection** — soft shots, blown highlights, and burst duplicates are flagged for you; you make the final call
- **Import only the keepers** — auto-organize by date / camera / sequence, with a completion report: imported, skipped, and failed files at a glance
- **One-click picks export** — copy your starred or labeled selects to a folder for the client, XMP sidecars included
- **Seamless Lightroom handoff** — ratings and labels go into XMP sidecars and show up in Lightroom, no re-culling
- **Data safety first** — no delete feature, never overwrites existing files, MD5 verification after copying, sidecars only — originals untouched (see FAQ)
- **Auto-update** — upgrade in-app when a new version ships

<!-- 📸 Screenshot placeholder 2: viewer at 1:1 zoom, save as assets/screenshot-viewer-1to1.jpg -->
<!-- 📸 Screenshot placeholder 3: import completion report, save as assets/screenshot-import-report.jpg -->
<!-- 📸 Screenshot placeholder 4: shortcut cheat sheet (press ?), save as assets/screenshot-shortcuts.jpg -->

## Download & Install

Windows 10 / 11. Get the latest build from [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases/latest):

| File | Description |
|------|-------------|
| `ImageFilter_x64-setup.exe` | Installer (recommended) |
| `ImageFilter_x64_zh-CN.msi` | MSI installer |

Double-click and follow the prompts. If downloads are slow, use the [official website](https://tensyn.online/#download).

> **"Windows protected your PC" on install?**
> The installer is not code-signed yet (signing is being arranged through a free open-source program), which is what triggers this warning — it does not mean the software is unsafe. Click "More info" → "Run anyway". The project is open source; you can audit the code or build it yourself.

Experimental macOS and Android builds are on [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases), but **Windows is the primary platform** and macOS is not fully verified on real hardware. The Android client connects to the desktop app over your LAN (enable **Settings → Gallery Service** on the desktop and pair by QR code; the service is off by default and LAN-only).

## Quick Start

1. **Insert the card** — SD card or camera; the device appears in the sidebar instantly
2. **Cull** — open the photo folder and rate with `J` / `X` / `1`–`5`; double-click for the viewer and press `Z` to check focus at 1:1
3. **Import** — pick a destination folder at the bottom and click Import; only keepers are copied, and you get a completion report

Organize on import with templates: `{date}` date taken, `{camera}` camera model, `{seq}` sequence number, `{original}` original file name. For example `{date}/{camera}/{seq}.{ext}` produces `2026-08-10/Sony_A7M4/0001.ARW`, with ratings and labels written to `0001.xmp`.

## Supported Formats

| Type | Formats |
|------|---------|
| RAW | Sony ARW, Canon CR2 / CR3, Nikon NEF, Fujifilm RAF, Olympus ORF, Panasonic RW2, Pentax PEF, Samsung SRW, DNG |
| DNG note | Includes **JPEG XL-compressed DNG** from Lightroom HDR / panorama merges — previews work |
| Images | JPG, PNG, TIFF, WebP, HEIC / HEIF, GIF, BMP |
| Video | MP4, MOV, AVI, MKV (browse & import) |

## Keyboard Shortcuts

Press `?` or `F1` in the app for the full cheat sheet. The essentials:

| Key | Action |
|-----|--------|
| `J` / `X` | Keep (3 stars) / Reject (0 stars) |
| `1`–`5` | Star rating |
| `Ctrl`/`Alt` + `1`–`5` | Color label (`+0` clears) |
| Arrow keys | Move in grid; previous / next in viewer |
| `Enter` / `Space` | Open viewer / select |
| `Z` | Viewer 1:1 zoom / back to fit |
| `+` / `-` / `0` | Viewer zoom / reset view |
| `R` / `Shift+R` | Rotate in viewer |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `?` / `F1` | Shortcut cheat sheet |

## FAQ

**Can it delete or damage my photos?**
No. There is no delete feature. Import and export only copy, never overwrite existing files (name clashes are renamed or skipped), copies are MD5-verified, and ratings/labels go to XMP sidecars — originals are never modified. Files on your card stay exactly as they were.

**How does it work with Lightroom?**
Ratings and color labels are written to XMP sidecars. Import the destination folder into Lightroom and your marks are already there. A Lightroom handoff helper is included on Windows.

**How accurate is blur/duplicate detection?**
It flags, you decide: blur, over/underexposure, and near-duplicate bursts are marked so you can skim fast. Known blind spots: very noisy high-ISO blur may be missed, and sharp low-contrast scenes (fog, snow) may be flagged. The 1:1 focus check is the final word.

**Are my photos uploaded anywhere?**
No. Everything is local — no account, no cloud. Auto-update only checks the version manifest on GitHub.

**Why the install warning?**
The installer is not code-signed yet, and Windows warns about all unsigned software. Signing via a free open-source program is in progress; until then, "Run anyway" installs it, or build from source if you prefer.

**macOS / mobile support?**
Windows first. macOS builds exist but are not fully verified; the Android client can browse and cull over your LAN via the desktop app. Issues with your OS version are welcome.

## Development

Requirements: Node.js 20+, stable Rust, MSVC Build Tools.

```bash
git clone https://github.com/XUTENGXIANG/ImageFilter.git
cd ImageFilter
npm install
npx tauri dev    # dev mode (hot reload)
npx tauri build  # build installers into src-tauri/target/release/bundle/
```

Stack: Tauri 2 + React 19 + TypeScript, Rust backend (rawler and friends for RAW decoding), SQLite for import history. Read the [handoff doc](docs/ImageFilter-交接与上手.md) before contributing; see the [docs index](docs/README.md) and [release notes](docs/ImageFilter-更新说明.md).

## Feedback

Bugs, ideas, and camera-format requests: [GitHub Issues](https://github.com/XUTENGXIANG/ImageFilter/issues). Version, OS, and reproduction steps help a lot.

Built on Tauri, rawler, jxl, and other open-source projects — thanks to their maintainers.

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

- Only Windows installers (NSIS) built by GitHub Actions from this repository (<https://github.com/XUTENGXIANG/ImageFilter>) are signed; no locally built binaries are signed.
- Authoring, code review, and release approval are all handled by the repository owner, XUTENGXIANG. Every release signing request requires manual approval before it is executed.
- Signed installers are distributed via [GitHub Releases](https://github.com/XUTENGXIANG/ImageFilter/releases) and the [official download page](https://tensyn.online/#download).

## License

**AGPL-3.0-or-later** (GNU Affero General Public License v3.0 or later). Full text in [LICENSE](LICENSE), third-party notices in [NOTICE](NOTICE).

In short: use, modify, and distribute freely, but distributions must include the complete source and derivatives must stay AGPL; offering a modified version over a network also requires providing source (AGPL section 13). Closed-source distribution is not permitted. Provided "as is", without warranty. Copyright holder: **XUTENGXIANG** (2026).

Historical licensing: releases up to and including v1.3.0 were MIT-licensed; that grant remains valid for those who received them (archived at [`docs/archive/LICENSE-MIT-1.3.0.txt`](docs/archive/LICENSE-MIT-1.3.0.txt)). Later releases are AGPL-3.0-or-later only. Corresponding source: <https://github.com/XUTENGXIANG/ImageFilter>
