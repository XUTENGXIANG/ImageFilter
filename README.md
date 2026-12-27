<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="ImageFilter" width="96">
</p>

<h1 align="center">ImageFilter</h1>

<p align="center">
  <strong>先选片，再导入。</strong>插卡就能看、键盘快速筛，只把留下的照片进 Lightroom。
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/github/v/release/XUTENGXIANG/ImageFilter?sort=semver&amp;color=1f883d" alt="Release"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml/badge.svg" alt="Build"></a>
  <a href="#"><img src="https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey" alt="Platform"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/XUTENGXIANG/ImageFilter" alt="License"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/badge/download-latest-green" alt="Download"></a>
</p>

<p align="center">
  <a href="https://tensyn.online/#download"><img src="https://img.shields.io/badge/%E5%AE%98%E7%BD%91-tensyn.online-8b5cf6" alt="官网"></a>
  &nbsp;·&nbsp;
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-Read%20in%20English-3b82f6" alt="English"></a>
</p>

---

拍完一场回来，卡里几千张 RAW。传统流程是整卡导进 Lightroom，再慢慢筛——废片占硬盘、占目录、占时间。

**ImageFilter 把初筛放在导入之前**：插卡直接预览，用键盘打星、打色标，模糊和连拍重复自动帮你标出来，最后只把保留的照片复制到目标文件夹，星级和色标写进 XMP 边车，进 Lightroom 直接接着修。

全程本地处理，照片不上传任何服务器。免费开源。

<!-- 📸 截图占位 1：主界面网格（真实照片、带星级/标记），建议深色主题，宽度 ≥1600px，存为 assets/screenshot-main.jpg 后替换下方图片 -->

<p align="center">
  <a href="assets/screenshot-light-grid.jpg"><img src="assets/screenshot-light-grid.jpg" alt="ImageFilter 主界面" width="820"></a>
</p>

## 为什么用它

- **插卡即看，不用先导入**——插入存储卡立刻识别，点开文件夹就能浏览，缩略图秒级出现
- **键盘选片，手不离键盘**——`J` 保留、`X` 废弃、`1`–`5` 打星、色标一键打，和 Lightroom 一样的手感，筛几千张不累
- **1:1 验焦**——大图里按 `Z` 放大到原始像素，拖动看细节，糊没糊一眼确认；工具栏有 1:1 按钮和实时缩放比例
- **模糊 / 过曝 / 连拍重复自动标记**——拍糊的、曝掉的、连拍里重复的先帮你标出来，你只做最后决定
- **只导留下的**——按日期/相机/序号自动命名归档，导入完有报告：成功多少、跳过多少、失败哪几张，一目了然
- **精选一键导出**——按星级或色标把精选照片单独拷一份出来发客户，XMP 边车一起走
- **Lightroom 无缝衔接**——星级、色标写进 XMP 边车文件，导入 Lightroom 后标记都在，不用重筛一遍
- **数据安全优先**——没有删除功能、绝不覆盖已有文件、复制后 MD5 校验、只写边车不改原图（见下方常见问题）
- **自动更新**——有新版软件内一键升级，不用手动下载

<!-- 📸 截图占位 2：查看器 1:1 验焦（放大状态、能看到比例显示），存为 assets/screenshot-viewer-1to1.jpg -->
<!-- 📸 截图占位 3：导入完成报告弹窗，存为 assets/screenshot-import-report.jpg -->
<!-- 📸 截图占位 4：快捷键速查面板（按 ? 打开），存为 assets/screenshot-shortcuts.jpg -->

## 下载安装

Windows 10 / 11，从 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases/latest) 下载最新版：

| 文件 | 说明 |
|------|------|
| `ImageFilter_x64-setup.exe` | 安装包，推荐 |
| `ImageFilter_x64_zh-CN.msi` | MSI 安装包 |

双击运行，按提示完成安装。下载慢可用[官网](https://tensyn.online/#download)直链。

> **安装时弹出「Windows 已保护你的电脑」？**
> 这是因为安装包暂时没有代码签名（签名证书在申请中），不代表软件有问题。点「更多信息」→「仍要运行」即可安装。软件开源，代码都在这个仓库里，可以自己检查或自己构建。

macOS 和 Android 有实验性版本在 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases)，但目前以 **Windows 为主**，macOS 未充分实机验证。Android 客户端通过局域网连接桌面端（桌面端 **设置 → 图库服务** 打开后扫码配对，服务默认关闭、只监听局域网）。

## 快速上手

1. **插卡**——插入 SD 卡或连接相机，左侧自动出现设备（插拔即时响应，不用等）
2. **选片**——点进照片文件夹，键盘 `J` / `X` / `1`–`5` 快速筛，双击打开大图按 `Z` 验焦
3. **导入**——底部选好目标文件夹，点「导入」，只有保留的照片会被复制过去，完成后看导入报告

导入时可以按模板自动组织文件：`{date}` 拍摄日期、`{camera}` 相机型号、`{seq}` 序号、`{original}` 原文件名。例如 `{date}/{camera}/{seq}.{ext}` 生成 `2026-08-10/Sony_A7M4/0001.ARW`，星级色标同时写成 `0001.xmp` 边车。

## 支持的格式

| 类型 | 格式 |
|------|------|
| RAW | 索尼 ARW、佳能 CR2 / CR3、尼康 NEF、富士 RAF、奥林巴斯 ORF、松下 RW2、宾得 PEF、三星 SRW、DNG |
| DNG 特别说明 | 包括 Lightroom HDR / 全景合成的 **JPEG XL 压缩 DNG**，可以直接预览 |
| 常用图片 | JPG、PNG、TIFF、WebP、HEIC / HEIF、GIF、BMP |
| 视频 | MP4、MOV、AVI、MKV（浏览与导入） |

## 快捷键

软件里按 `?` 或 `F1` 随时打开速查面板。最常用的：

| 按键 | 功能 |
|------|------|
| `J` / `X` | 保留（3 星）/ 废弃（0 星） |
| `1`–`5` | 星级评分 |
| `Ctrl`/`Alt` + `1`–`5` | 色标（`+0` 清除） |
| `←` `→` `↑` `↓` | 网格移动；查看器里切换照片 |
| `Enter` / `Space` | 打开查看器 / 勾选 |
| `Z` | 查看器 1:1 放大 / 回适应窗口 |
| `+` / `-` / `0` | 查看器缩放 / 重置视图 |
| `R` / `Shift+R` | 查看器旋转 |
| `Ctrl+Z` / `Ctrl+Shift+Z` | 撤销 / 重做 |
| `?` / `F1` | 快捷键速查 |

## 常见问题

**会不会误删或改坏我的照片？**
不会。ImageFilter 没有删除功能；导入和导出都是复制，绝不覆盖目标位置已有的文件（重名自动改名或跳过）；复制完成后做 MD5 校验确认数据完整；星级色标只写 XMP 边车文件，不动原图一个字节。卡里的原片始终原样。

**和 Lightroom 怎么配合？**
选片时打的星级、色标会写进 XMP 边车。把导入后的文件夹导入 Lightroom，标记直接都在，接着精修就行。Windows 上还有 Lightroom 衔接功能。

**模糊/重复检测准吗？**
它是辅助标记，不是替你做决定：模糊、过曝、欠曝、连拍近似重复会自动标出，方便你快速过一遍。已知两个盲区：高 ISO 噪声大的模糊照片可能漏标，雾天/雪景的清晰照片可能误标——最终以 1:1 验焦为准。

**照片会上传吗？**
不会。所有处理都在本地完成，没有账号、没有云端。自动更新只检查 GitHub 上的新版本清单。

**为什么安装有警告？**
安装包还没代码签名，Windows 对未签名软件都会弹这个提示。签名在申请中（开源项目免费签名方案），在此之前点「仍要运行」即可，介意的话可以看源码自己构建。

**支持 macOS / 手机吗？**
目前 Windows 优先。macOS 有构建但未充分实机验证；Android 客户端可通过局域网连桌面端看图选片。遇到问题欢迎提 Issue 并附系统版本。

## 开发

环境要求：Node.js 20+、Rust stable、MSVC Build Tools。

```bash
git clone https://github.com/XUTENGXIANG/ImageFilter.git
cd ImageFilter
npm install
npx tauri dev    # 开发模式（热重载）
npx tauri build  # 构建安装包，产物在 src-tauri/target/release/bundle/
```

技术栈：Tauri 2 + React 19 + TypeScript，Rust 后端（rawler 等解码 RAW），SQLite 存导入历史。接手开发先读 [交接与上手](docs/ImageFilter-交接与上手.md)，全部文档见 [文档索引](docs/README.md)，版本变更见 [更新说明](docs/ImageFilter-更新说明.md)。

## 反馈

问题、建议、想支持的相机格式，请提到 [Issues](https://github.com/XUTENGXIANG/ImageFilter/issues)，附上版本、系统和复现步骤最有帮助。

项目依赖 Tauri、rawler、jxl 等开源项目，感谢它们的维护者。

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation.

- 只签署由 GitHub Actions 从本仓库（<https://github.com/XUTENGXIANG/ImageFilter>）源码构建的 Windows 安装包（NSIS），不在本地构建后签名。
- 作者、代码审核与发布审批均由仓库所有者 XUTENGXIANG 负责；每次发布签名需人工审批后才执行。
- 签名后的安装包通过 [GitHub Releases](https://github.com/XUTENGXIANG/ImageFilter/releases) 和[官网下载页](https://tensyn.online/#download)分发。

## 许可

**AGPL-3.0-or-later**（GNU Affero 通用公共许可证第 3 版或更新版本），完整文本见 [LICENSE](LICENSE)，第三方声明见 [NOTICE](NOTICE)。

简单说：可以自由使用、修改、分发，但分发时必须提供完整源代码，衍生作品同样以 AGPL 授权；修改后让用户通过网络交互时也必须提供源代码（AGPL 第 13 条）。不能闭源分发或嵌入闭源产品。软件按「原样」提供，不含担保。版权所有者：**XUTENGXIANG**（2026）。

历史授权：截至 v1.3.0（含）的版本曾以 MIT 发布，该授权对已获取者持续有效，文本存档于 [`docs/archive/LICENSE-MIT-1.3.0.txt`](docs/archive/LICENSE-MIT-1.3.0.txt)；之后版本仅 AGPL-3.0-or-later。对应源代码：<https://github.com/XUTENGXIANG/ImageFilter>
