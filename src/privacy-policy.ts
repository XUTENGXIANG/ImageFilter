// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 隐私协议正文(草稿, 待作者确认)。与交付草稿 IF-隐私协议草稿.md 一致;
// 口径按代码事实核对: 本地运行/无遥测/伴侣局域网明文 HTTP/更新查 GitHub。
// 长正文不进 i18n 词条文件(会淹没界面文案), 按语言整段存放; 入口标签走 i18n。

export const PRIVACY_POLICY_ZH = `最后更新：2027-01-01（草稿）

ImageFilter（以下简称「本软件」）是一款在本地运行的照片筛图与导入工具。本协议说明本软件处理哪些数据、数据存在哪里、以及哪些情况下会发生网络通信。

1. 本地运行，不上传照片
本软件的筛图、分析、评分、导入功能全部在你的电脑上本地运行。你的照片、星级评分、XMP 边车文件和导入记录不会被上传到任何服务器，作者也无法访问这些内容。

2. 无遥测与统计
本软件不包含遥测、行为统计或崩溃自动上报功能，不收集使用数据，不建立用户画像，也不需要注册账号。

3. 本地保存的数据
以下数据只保存在你的设备上：应用设置（语言、主题、导入规则等）；缩略图与预览缓存；运行日志（保存在应用数据目录的 logs 文件夹，按天轮转、保留 7 天；日志可能包含文件路径等排查信息，不包含照片内容）。
日志不会自动发送。只有当你主动把日志文件发给开发者排查问题时，开发者才会看到其中内容；发送前请自行确认可接受其中包含的路径信息。
你可以随时删除缓存与日志文件；卸载本软件后，应用数据目录可能需要手动清理。

4. 手机伴侣（局域网）
手机伴侣功能默认关闭，需由你在桌面端手动开启。开启后：桌面端在局域网内提供服务，手机通过同一局域网连接；照片预览、评分同步等数据只在你的局域网内传输，不经过任何外部服务器；配对令牌保存在桌面端本地配置文件与你的手机上，用于验证连接设备；当前版本局域网传输为明文 HTTP（未加密）。在不可信的共享网络（如公共 Wi-Fi）中，同一网段的设备理论上可能嗅探传输内容。建议只在可信的家庭或工作网络中使用，并可在不用时关闭该功能、轮换配对码。

5. 检查更新（GitHub）
本软件会向 GitHub 查询最新版本信息（启动后静默检查，以及你在「关于」页手动检查时）。该请求只获取版本信息，不发送你的照片、设置或使用数据；但与任何网络请求一样，GitHub 会收到你的 IP 地址等连接信息，其处理受 GitHub 自身隐私政策约束。下载更新包同样来自 GitHub Releases。

6. 第三方链接与服务
本软件可能打开外部链接（如 GitHub 仓库、发布页、官网）。打开后你与相应网站的交互受其各自的隐私政策约束，本软件不对其负责。本软件调用 Lightroom 等本机已安装软件时，数据只在本机程序之间传递。

7. 你的权利
由于本软件不收集、不上传你的个人数据，作者处不存在可供查询、更正或删除的你的数据。你设备上的数据完全由你控制，可随时查看、导出或删除。

8. 协议变更
本协议如有变更，会随软件新版本发布并更新文首日期。涉及数据处理方式的实质变更会在发布说明中注明。

9. 联系方式
如对本协议有疑问，请通过 GitHub 仓库 Issues 联系：https://github.com/XUTENGXIANG/ImageFilter/issues`;

export const PRIVACY_POLICY_EN = `Last updated: 2027-01-01 (draft)

ImageFilter ("the Software") is a photo culling and import tool that runs locally. This policy explains what data the Software handles, where it is stored, and when network communication occurs.

1. Local operation; no photo uploads
Culling, analysis, rating, and import all run locally on your computer. Your photos, star ratings, XMP sidecars, and import records are never uploaded to any server, and the author cannot access them.

2. No telemetry or analytics
The Software contains no telemetry, usage analytics, or automatic crash reporting. It does not collect usage data, build user profiles, or require an account.

3. Data stored locally
The following data is stored only on your device: app settings (language, theme, import rules, etc.); thumbnail and preview caches; runtime logs (in the logs folder of the app data directory, rotated daily and kept for 7 days; logs may contain file paths and similar diagnostic information, but not photo content).
Logs are never sent automatically. The developer only sees log contents if you choose to send the files for troubleshooting; please check that you are comfortable with the paths they contain before sending.
You may delete caches and logs at any time. After uninstalling, the app data directory may need to be removed manually.

4. Phone companion (local network)
The phone companion is off by default and must be enabled manually on the desktop. When enabled: the desktop serves your phone over the same local network; photo previews, rating sync, and similar data travel only within your LAN, never through external servers; the pairing token is stored in a local config file on the desktop and on your phone, and is used to authenticate connecting devices; in the current version, LAN traffic uses plain HTTP (unencrypted). On an untrusted shared network (such as public Wi-Fi), other devices on the same segment could in theory sniff the traffic. We recommend using this feature only on trusted home or work networks, turning it off when not needed, and rotating the pairing code if in doubt.

5. Update checks (GitHub)
The Software queries GitHub for the latest version (a silent check after startup, and when you check manually on the About page). These requests only fetch version information and do not send your photos, settings, or usage data. As with any network request, GitHub receives connection information such as your IP address, handled under GitHub's own privacy policy. Update packages are also downloaded from GitHub Releases.

6. Third-party links and services
The Software may open external links (such as the GitHub repository, release pages, or the official website). Your interactions with those sites are governed by their own privacy policies. When the Software invokes locally installed apps such as Lightroom, data passes only between programs on your machine.

7. Your rights
Because the Software does not collect or upload your personal data, the author holds no data about you to access, correct, or delete. Data on your device is entirely under your control and can be viewed, exported, or deleted at any time.

8. Changes to this policy
Changes will ship with new versions of the Software and update the date above. Material changes to data handling will be noted in the release notes.

9. Contact
Questions about this policy: please use the GitHub repository Issues page: https://github.com/XUTENGXIANG/ImageFilter/issues`;
