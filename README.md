<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="ImageFilter" width="96">
</p>

<h1 align="center">ImageFilter</h1>

<p align="center">
  <strong>先选片，再导入。</strong>
</p>

<p align="center">
  面向摄影师的 Windows 选片与导入工具。插卡直接浏览，键盘打星，只把留下的照片复制进 Lightroom。
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><img src="https://img.shields.io/github/v/release/XUTENGXIANG/ImageFilter?sort=semver&amp;color=1f883d" alt="Latest release"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml"><img src="https://github.com/XUTENGXIANG/ImageFilter/actions/workflows/build.yml/badge.svg" alt="Build status"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%2F11-lightgrey" alt="Windows 10 and 11">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/XUTENGXIANG/ImageFilter" alt="License"></a>
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases"><img src="https://img.shields.io/github/downloads/XUTENGXIANG/ImageFilter/total" alt="Downloads"></a>
</p>

<p align="center">
  <a href="https://github.com/XUTENGXIANG/ImageFilter/releases/latest"><strong>下载最新版</strong></a>
  ·
  <a href="https://tensyn.online">官网</a>
  ·
  <a href="https://tensyn.online/privacy">隐私协议</a>
  ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="assets/screenshot-show.png"><img src="assets/screenshot-show.png" alt="ImageFilter 主界面" width="860"></a>
</p>

拍完一场回来，卡里几千张 RAW。整卡导进 Lightroom 再慢慢筛，废片会占硬盘、占目录，也占时间。

ImageFilter 把初筛放在导入之前。插卡就能看，用键盘打星，模糊、过曝和连拍重复先标出来。最后只复制保留的照片，星级写进 XMP 边车。进 Lightroom 后，标记还在。

所有处理都在本机完成。照片不上传，没有账号，也没有云端目录。

## 功能

### 插卡浏览，键盘选片

插入存储卡后，左侧会出现设备。打开文件夹即可浏览，不需要先把照片导入软件自己的目录。

- `J` 保留，`X` 废弃，`1` 到 `5` 打星
- 方向键移动，`Enter` 打开大图，`Space` 勾选
- RAW 打开时先显示内嵌预览，完整解码完成后自动替换
- 缩略图优先使用 Windows 已缓存的结果，没有缓存时读取 RAW 内嵌预览
- 浅色、深色和跟随系统三种主题

<p align="center">
  <a href="assets/screenshot-light-main.png"><img src="assets/screenshot-light-main.png" alt="ImageFilter 浅色主界面" width="860"></a>
</p>

### 1:1 验焦

大图里按 `Z` 放大到原始像素，拖动查看细节。工具栏会显示当前缩放比例。

按 `F` 打开焦点峰值，合焦边缘会以红色标出。按 `H` 打开高光警告，过曝区域会闪烁提示。两个功能也可以在查看器工具栏里开关。

<table>
  <tr>
    <td width="50%"><a href="assets/screenshot-F.png"><img src="assets/screenshot-F.png" alt="焦点峰值"></a></td>
    <td width="50%"><a href="assets/screenshot-H.png"><img src="assets/screenshot-H.png" alt="高光警告"></a></td>
  </tr>
  <tr>
    <td align="center">焦点峰值（<code>F</code>）</td>
    <td align="center">高光警告（<code>H</code>）</td>
  </tr>
</table>

### 自动标记，决定仍由你做

ImageFilter 会标记模糊、过曝、欠曝和连拍近似重复，并从一组近似照片中标出相对清晰的一张。

这套检测是经过校准的启发式规则，不是神经网络。它负责把可疑照片挑出来，不替摄影师删片。已知限制也写在明处：高 ISO 噪声可能让模糊照片漏标，雾天和雪景的清晰照片可能被误标。拿不准时，用 1:1 验焦确认。

### 导入与精选导出

导入时只复制保留的照片。目标文件夹可以按日期、相机和序号自动组织，完成后会给出导入报告，列明成功、跳过和失败的文件。

精选导出按最低星级复制照片，XMP 边车会一起复制。需要给客户发一组初选时，不必再从原文件夹里逐张挑。

文件安全规则固定不变：

- 没有删除功能
- 导入和导出只复制，不覆盖已有文件
- 重名时自动改名或跳过
- 复制完成后做 MD5 校验
- 星级只写 XMP 边车，不修改原图
- 存储卡中的原片保持原样

### 手机伴侣

Android 伴侣通过局域网连接桌面端。桌面端在 **设置 → 手机伴侣** 中开启服务后，手机扫码或输入配对码连接。

手机上可以滑动选片、打星、双指缩放和双击放大。结果会同步回桌面端，并写入 XMP 边车。服务默认关闭，只监听局域网。配对令牌保存在本机。

### 设置与维护

设置按通用、外观、浏览与选片、导入与衔接、手机伴侣、使用说明和关于分类。常用项目包括缓存占用与清理、性能档位、导入规则、快捷键修改、设置备份与恢复、减少动态效果和高对比度。

软件会检查 GitHub 上的新版本。日志保存在本机，可在 **设置 → 关于** 中打开日志文件夹。反馈问题时附上日志，定位会快很多。

## 下载

适用于 Windows 10 和 Windows 11。前往 [Releases](https://github.com/XUTENGXIANG/ImageFilter/releases/latest) 下载最新版，也可以使用[官网下载页](https://tensyn.online/#download)。

| 文件 | 说明 |
| --- | --- |
| `ImageFilter_x64-setup.exe` | Windows 安装包，推荐 |
| `ImageFilter_x64_zh-CN.msi` | Windows MSI 安装包 |
| Android APK | 手机伴侣，与桌面端配合使用 |

> **安装时出现「Windows 已保护你的电脑」？**
>
> 当前安装包暂未做代码签名，SmartScreen 会给出提示。点击「更多信息」，再点击「仍要运行」即可安装。项目源代码公开在本仓库中，也可以自行检查或构建。

macOS 构建会随 Release 提供，但目前没有经过充分的实机验证。日常使用请以 Windows 版为准。

## 快速上手

1. 插入 SD 卡或连接相机，等待左侧出现设备。
2. 打开照片文件夹，用 `J`、`X` 和 `1` 到 `5` 选片。双击照片打开大图，按 `Z` 验焦。
3. 在底部选择目标文件夹，点击导入。完成后查看导入报告。
4. 将导入后的文件夹加入 Lightroom，星级会随 XMP 边车一并读入。

导入路径支持模板：

| 变量 | 含义 |
| --- | --- |
| `{date}` | 拍摄日期 |
| `{camera}` | 相机型号 |
| `{seq}` | 序号 |
| `{original}` | 原文件名 |
| `{ext}` | 扩展名 |

例如 `{date}/{camera}/{seq}.{ext}` 会生成 `2026-08-10/Sony_A7M4/0001.ARW`，星级写入同目录的 `0001.xmp`。

## 界面

<table>
  <tr>
    <td width="50%"><a href="assets/screenshot-dark.png"><img src="assets/screenshot-dark.png" alt="ImageFilter 深色界面"></a></td>
    <td width="50%"><a href="assets/screenshot-dark-lists.png"><img src="assets/screenshot-dark-lists.png" alt="ImageFilter 深色列表界面"></a></td>
  </tr>
  <tr>
    <td width="50%"><a href="assets/screenshot-ligh-lists.png"><img src="assets/screenshot-ligh-lists.png" alt="ImageFilter 浅色列表界面"></a></td>
    <td width="50%"><a href="assets/screenshot-dark-lists-mini.png"><img src="assets/screenshot-dark-lists-mini.png" alt="ImageFilter 紧凑界面"></a></td>
  </tr>
</table>

## 支持的格式

| 类型 | 格式 |
| --- | --- |
| RAW | Sony ARW、Canon CR2 / CR3、Nikon NEF、Fujifilm RAF、Olympus ORF、Panasonic RW2、Pentax PEF、Samsung SRW、DNG |
| DNG | 包括 Lightroom HDR 和全景合成生成的 JPEG XL 压缩 DNG |
| 图片 | JPG、PNG、TIFF、WebP、HEIC / HEIF、GIF、BMP |
| 视频 | MP4、MOV、AVI、MKV，可浏览和导入 |

## 快捷键

在软件中按 `?` 或 `F1`，可以打开 **设置 → 使用说明** 查看完整说明。常用快捷键如下：

| 按键 | 功能 |
| --- | --- |
| `J` / `X` | 保留（3 星）/ 废弃（0 星） |
| `1` 到 `5` | 星级评分 |
| `←` `→` `↑` `↓` | 网格移动；查看器中切换照片 |
| `Enter` / `Space` | 打开查看器 / 勾选 |
| `Ctrl+A` | 全选当前可见照片 |
| `Z` | 1:1 放大 / 回到适应窗口 |
| `F` / `H` | 焦点峰值 / 高光警告 |
| `+` / `-` / `0` | 放大 / 缩小 / 重置视图 |
| `R` / `Shift+R` | 旋转 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `Ctrl+,` | 打开设置 |
| `?` / `F1` | 使用说明 |

部分快捷键可以在设置中修改。修改时如果与现有快捷键冲突，软件会给出提示。

## 常见问题

### 会不会误删或改坏照片？

不会。ImageFilter 没有删除功能。导入和导出只复制文件，不覆盖已有文件，复制后做 MD5 校验。星级写入 XMP 边车，原图和卡内文件不做修改。

### 和 Lightroom 怎么配合？

选片时打的星级会写入 XMP 边车。把导入后的文件夹加入 Lightroom，星级会直接显示。Windows 版还提供 Lightroom 衔接功能。

### 模糊和重复检测准吗？

它适合做初筛标记，不适合替你做最终决定。高 ISO 噪声、雾天和雪景都可能影响结果。重要照片请用 1:1 验焦确认。

### 照片会上传吗？

不会。浏览、检测、导入和导出都在本机完成。自动更新只读取 GitHub 上的版本信息。手机伴侣只在局域网内与桌面端通信。详细说明见[隐私协议](https://tensyn.online/privacy)。

### 为什么安装时有警告？

当前 Windows 安装包暂未签名。SmartScreen 对未签名安装包都会提示。点击「更多信息」和「仍要运行」即可。介意的话，可以从源代码自行构建。

### 支持 macOS 和手机吗？

Windows 是主要平台。macOS 构建尚未充分实机验证。Android 手机伴侣通过局域网连接桌面端，用于滑动选片和打星。

## 开发

环境要求：Node.js 20 或更高版本、Rust stable、MSVC Build Tools。

```bash
git clone https://github.com/XUTENGXIANG/ImageFilter.git
cd ImageFilter
npm install
npx tauri dev
npx tauri build
```

构建产物位于 `src-tauri/target/release/bundle/`。

技术栈为 Tauri 2、React 19、TypeScript 和 Rust。RAW 解码使用 rawler 等开源库，导入历史保存在 SQLite 中。

参与开发前，请先阅读[交接与上手](docs/ImageFilter-交接与上手.md)。全部文档见[文档索引](docs/README.md)，版本变化见[更新说明](docs/ImageFilter-更新说明.md)。

## 反馈

问题、建议和相机格式需求，请提交到 [Issues](https://github.com/XUTENGXIANG/ImageFilter/issues)。附上软件版本、Windows 版本、相机型号和复现步骤，会更容易定位。

如果 ImageFilter 对你的工作流有帮助，欢迎点一个 Star。实际使用中的问题和建议，也欢迎直接提出来。

项目使用了 Tauri、rawler、jxl 等开源项目，感谢这些项目的维护者。

## 代码签名

当前安装包**暂未签名**。Windows 安装包未做代码签名，SmartScreen 会提示，点击「更多信息 → 仍要运行」即可。

## 许可

ImageFilter 使用 **AGPL-3.0-or-later** 许可。完整文本见 [LICENSE](LICENSE)，第三方声明见 [NOTICE](NOTICE)。

你可以自由使用、修改和分发本软件。分发时必须提供完整源代码，衍生作品也必须使用 AGPL。修改后通过网络向用户提供交互服务时，同样必须提供源代码。软件按「原样」提供，不含担保。

版权所有者：**XUTENGXIANG**（2026）。

截至 v1.3.0（含）的版本曾以 MIT 许可发布，该授权对已经取得这些版本的用户持续有效，文本存档于 [`docs/archive/LICENSE-MIT-1.3.0.txt`](docs/archive/LICENSE-MIT-1.3.0.txt)。后续版本仅使用 AGPL-3.0-or-later。

源代码：<https://github.com/XUTENGXIANG/ImageFilter>
