<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="ImageFilter" width="96">
</p>

<h1 align="center">ImageFilter</h1>

<p align="center">
  照片筛选导入工具 — 快速预览、筛选、导入，全程本地处理
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/github/v/release/XUTENGXIANG/ImageFilter?sort=semver&amp;color=1f883d" alt="Release"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/android.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/android.yml/badge.svg" alt="Android"></a>
  <a href="#"><img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20%7C%20macOS%20%7C%20Android-lightgrey" alt="Platform"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/XUTENGXIANG/ImageFilter" alt="License"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/badge/download-latest-green" alt="Download"></a>
</p>

<p align="center">
  <a href="https://tensyn.online/#download"><img src="https://img.shields.io/badge/%E5%AE%98%E7%BD%91-tensyn.online-8b5cf6" alt="官网"></a>
  &nbsp;·&nbsp;
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-Read%20in%20English-3b82f6" alt="English"></a>
</p>

---

## 目录

- [简介](#简介)
- [界面](#界面)
- [安装](#安装)
- [快速上手](#快速上手)
- [技术栈](#技术栈)
- [开发](#开发)
- [项目结构](#项目结构)
- [文档](#文档)
- [已知限制](#已知限制)
- [参与开发](#参与开发)
- [反馈与致谢](#反馈与致谢)
- [许可](#许可)

## 简介

传统流程是先把整张卡导入 Lightroom，再在几千张里筛。ImageFilter 把初筛放在导入之前：插卡直接看，用星级 / `J` / `X` 快速筛，最后只把保留的照片复制到目标目录。

为摄影师打造的 RAW 初筛工作流 —— 插卡识别、秒级预览、星级筛选、AI 辅助、一键归档

- 缩略图网格预览，快速初筛，LrC 同款星级筛选
- 主流 RAW 格式原生支持，DNG 内置专用解码器
- 模糊 / 过曝 / 连拍重复自动检测，星级评分辅助筛选
- 命名规则自动归档，MD5 校验保证数据完整
- 所有处理在本地完成

---

> **开发状态**
> - 尚处于待完善阶段，欢迎提出想法与建议！
> - 由于缺乏构建环境，macOS 版可能存在显著问题，请谅解，欢迎提交 issues。
> - 感谢所有贡献者！

---

## 界面

<table>
  <tr>
    <td align="center" width="50%"><a href="assets/screenshot-light-grid.jpg"><img src="assets/screenshot-light-grid.jpg" alt="浅色 · 主界面"></a><br><sub>浅色 · 主界面</sub></td>
    <td align="center" width="50%"><a href="assets/screenshot-light-clean.jpg"><img src="assets/screenshot-light-clean.jpg" alt="浅色 · 网格"></a><br><sub>浅色 · 网格</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><a href="assets/screenshot-light-empty.jpg"><img src="assets/screenshot-light-empty.jpg" alt="浅色 · 空状态"></a><br><sub>浅色 · 空状态</sub></td>
    <td align="center" width="50%"><a href="assets/screenshot-dark-empty.jpg"><img src="assets/screenshot-dark-empty.jpg" alt="深色 · 空状态"></a><br><sub>深色 · 空状态</sub></td>
  </tr>
</table>

双击照片打开全屏查看器：滚轮缩放、拖动平移、旋转，查看器中直接评分。界面支持深色 / 浅色主题、中英文切换、Windows Mica 毛玻璃背景。

## 安装

从 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases) 页面下载对应安装包：

| 文件 | 说明 |
|------|------|
| `ImageFilter_x64-setup.exe` | NSIS 安装包，推荐 |
| `ImageFilter_x64_zh-CN.msi` | MSI 安装包 |
| `ImageFilter-Mobile-<version>.apk` | Android 客户端（需与桌面端在同一局域网） |

双击运行，按提示完成安装。下载慢可用[官网](https://tensyn.online/#download)直链或 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases) 说明处下载；macOS 版请见 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases)。

Android 客户端通过局域网连到桌面端：在桌面端 **设置 → 图库服务** 打开服务，
再用手机扫码或手输地址配对。服务默认关闭，只监听局域网。

## 快速上手

1. 将 SD 卡或相机连接到电脑，左侧自动识别设备
2. 点击设备，浏览文件夹，点进目标文件夹查看照片
3. 单击勾选照片（再点取消），`Shift` 点击范围连选
4. 底部选择导入目标文件夹，点击"导入"

### 快捷键

| 按键 | 功能 |
|------|------|
| `J` | 保留（3 星） |
| `X` | 废弃（0 星） |
| `1`–`5` | 星级评分 |
| `←` / `→` | 查看器切换照片 |
| `R` / `Shift+R` | 查看器旋转 |
| `0` | 查看器重置视图 |

### 命名规则

导入时可按模板自动组织文件：

- `{date}` — 拍摄日期（2026-08-10）
- `{camera}` — 相机型号（Sony_A7M4）
- `{seq}` — 序号（0001）
- `{original}` — 原文件名

示例：`{date}/{camera}/{seq}.{ext}` 生成 `2026-08-10/Sony_A7M4/0001.ARW`

导入后的目录示例：

```text
2026-08-10/
  Sony_A7M4/
    0001.ARW
    0001.xmp
    0002.ARW
    0002.xmp
```

## 技术栈

| 层 | 技术 |
|----|------|
| 框架 | Tauri 2, React 19, TypeScript |
| UI | Tailwind CSS 4, shadcn/ui, IconPark |
| RAW 解码 | rawler, WIC, tinydng, zune-jpeg, fast_image_resize |
| 缩略图 | Windows Shell（WIC / IShellItemImageFactory）优先，失败回落内嵌预览 + zune-jpeg；磁盘缓存 |
| 图像分析 | image_hasher（感知哈希）+ 拉普拉斯 / 直方图 |
| 存储 | SQLite（导入历史 / 规则）+ XMP 边车 |
| 手机端 | Android Compose, Coil 3, OkHttp |
| 局域网服务 | axum 0.8, mDNS |

## 开发

环境要求：Node.js 20+、Rust stable、MSVC Build Tools。

```bash
# 克隆仓库
git clone https://github.com/XUTENGXIANG/ImageFilter.git
cd ImageFilter

# 安装依赖
npm install

# 开发模式（热重载）
npx tauri dev

# 构建安装包
npx tauri build
```

构建产物输出到 `src-tauri/target/release/bundle/`。

## 项目结构

```
src/                  # React 前端
  App.tsx             # 主界面（三栏布局 + 浮窗工具条）
  useScanner.ts       # 状态管理与业务逻辑
  viewer.tsx          # 图片查看器（渐进加载）
  i18n/               # 中英文翻译（zh / en）
  components/         # 浮窗面板/工具条/照片卡片等组件
src-tauri/            # Rust 后端
  src/
    scanner/          # 设备/浏览/EXIF/图片解码模块
    server/           # 内嵌局域网图库服务（axum + mDNS + 配对）
    analyzer.rs       # 模糊/曝光/重复检测
    importer.rs       # 导入引擎
    win_wic.rs        # Windows WIC 解码
    tinydng.rs        # DNG 解码（FFI）
  third_party/tinydng # DNG 解码器 C++ 源码
android/              # Android Compose 客户端
docs/                 # 交接文档、项目日志、SDD 计划与证据
```

## 文档

- [交接与上手](docs/ImageFilter-交接与上手.md) — 开发 / 接手先读
- [文档索引](docs/README.md) — 全部文档、归档与 SDD
- [更新说明](docs/ImageFilter-更新说明.md) — 版本变更

## 已知限制

- macOS 版尚未充分实机验证；遇到问题请附系统版本和复现步骤。
- Android 客户端只做局域网：桌面端需开启「图库服务」，手机与电脑在同一网络。
- Lightroom 衔接仅 Windows；「静默导入」尚未支持。
- 不提供删除功能；XMP 只写边车，不改原图。

## 参与开发

接手前先读 [交接与上手](docs/ImageFilter-交接与上手.md) —— 代码地图、关键机制、必守坑位和验证工具都在里面。

提 issue 请附版本、系统、复现步骤；改 UI 请附截图或录屏，改导入 / 边车请附测试文件和结果。

## 反馈与致谢

问题、建议和 bug 请提到 [Issues](https://github.com/XUTENGXIANG/ImageFilter/issues)。

项目依赖 Tauri、rawler、image_hasher、axum 等开源项目，感谢它们的维护者。

## 许可

本项目使用 **GNU Affero 通用公共许可证第 3 版（或更新版本）**，即 `AGPL-3.0-or-later`。完整文本见 [LICENSE](LICENSE)（[协议原文](https://www.gnu.org/licenses/agpl-3.0.html)），第三方组件声明见 [NOTICE](NOTICE)。

这是一份**强 copyleft** 许可证。你可以自由使用、修改、分发，但分发时必须同时提供完整对应源代码，且衍生作品必须同样以 AGPL-3.0 授权。特别注意 AGPL 第 13 条：如果你修改了本程序并让用户**通过网络**与之交互（例如 Android 端连接桌面端的同步服务），你必须向这些用户提供对应源代码。

**不能再闭源分发或嵌入闭源产品。** 商业使用允许，但同样受 copyleft 约束。

软件按「原样」提供，不含任何形式的担保。版权所有者：**XUTENGXIANG**（2026）。

**历史授权**：截至 v1.3.0（含）的已发布版本曾以 MIT 发布，该授权对已获取那些版本的人持续有效、不可撤回；其文本存档于 [`docs/archive/LICENSE-MIT-1.3.0.txt`](docs/archive/LICENSE-MIT-1.3.0.txt)。**自 v1.3.0 之后的版本起，仓库不再提供 MIT 选项，仅按 AGPL-3.0-or-later 授权。**

对应源代码地址：<https://github.com/XUTENGXIANG/ImageFilter>

这条要求在分发路径上都落实了：安装包（Windows NSIS / MSI）的安装向导里会显示这份协议，安装目录里会放 `LICENSE.txt` 与 `NOTICE.txt`（卸载时一并删除）；每个源文件头部都带 `SPDX-License-Identifier: AGPL-3.0-or-later`。

