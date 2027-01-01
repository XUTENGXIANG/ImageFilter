// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// ═══════════════════════════════════════════════════════
// 自动更新 —— 官方 tauri-plugin-updater 的薄封装。
//
// 流程: check() 拉 GitHub Release 的 latest.json → 有新版返回 Update 对象
// (版本号 + 更新说明) → 用户确认后 downloadAndInstall() 下载、验签、安装
// → relaunch() 重启。验签公钥在 tauri.conf.json, 私钥只在发布者手里,
// 所以下载到的包被篡改会被拒绝, 不会装上假更新。
//
// 与旧的 updater.ts(只比版本号、跳发布页)分工: 本文件负责"真更新",
// 旧文件保留作兜底 —— latest.json 还不存在(首个带自动更新的版本发布前)
// 或插件检查失败时, 设置面板退回旧的比版本号逻辑。
// ═══════════════════════════════════════════════════════

import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { frontendLog } from "./frontend-log";

/** 更新检查结果写进后端日志(排障用), 走统一打点的去重/脱敏。 */
const logUpdate = frontendLog;

export type { Update };

/** 检查更新。无新版返回 null; 网络/配置错误抛异常(调用方决定静默还是提示)。 */
export async function checkAutoUpdate(): Promise<Update | null> {
  try {
    const found = await check();
    logUpdate("info", found ? `自动更新检查: 有新版本 ${found.version}` : "自动更新检查: 已是最新");
    return found;
  } catch (e) {
    logUpdate("warn", `自动更新检查失败: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}

/**
 * 只下载不安装(后台更新用): 下载在后台静默进行, 不阻塞界面;
 * 完成后再由 installDownloadedUpdate 在用户确认时安装。
 * onProgress 语义同 installUpdate。
 */
export async function downloadUpdate(
  update: Update,
  onProgress?: (percent: number | null) => void,
): Promise<void> {
  let total = 0;
  let downloaded = 0;
  logUpdate("info", `自动更新后台下载开始: ${update.version}`);
  try {
    await update.download((event) => {
      switch (event.event) {
        case "Started":
          total = event.data.contentLength ?? 0;
          onProgress?.(total > 0 ? 0 : null);
          break;
        case "Progress":
          downloaded += event.data.chunkLength;
          onProgress?.(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null);
          break;
        case "Finished":
          onProgress?.(100);
          break;
      }
    });
  } catch (e) {
    logUpdate("error", `自动更新后台下载失败: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  logUpdate("info", `自动更新后台下载完成: ${update.version}`);
}

/** 安装已下载好的更新并重启。Windows 上安装器接管后应用退出, 同 installUpdate。 */
export async function installDownloadedUpdate(update: Update): Promise<void> {
  logUpdate("info", `自动更新开始安装已下载包: ${update.version}`);
  try {
    await update.install();
  } catch (e) {
    logUpdate("error", `自动更新安装失败: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  logUpdate("info", "自动更新安装完成, 即将重启");
  await relaunch();
}

/**
 * 下载并安装, 完成后重启应用。
 * onProgress 收到 0~100 的百分比(总大小未知时只报已下载字节, 百分比为 null)。
 * 注意: Windows 上安装程序接管后应用会退出, relaunch 可能不会执行到,
 * 这是正常行为(安装器 passive 模式装完会重新拉起)。
 */
export async function installUpdate(
  update: Update,
  onProgress?: (percent: number | null) => void,
): Promise<void> {
  let total = 0;
  let downloaded = 0;
  logUpdate("info", `自动更新开始下载安装: ${update.version}`);
  try {
    await update.downloadAndInstall((event) => {
    switch (event.event) {
      case "Started":
        total = event.data.contentLength ?? 0;
        onProgress?.(total > 0 ? 0 : null);
        break;
      case "Progress":
        downloaded += event.data.chunkLength;
        onProgress?.(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null);
        break;
      case "Finished":
        onProgress?.(100);
        break;
      }
    });
  } catch (e) {
    logUpdate("error", `自动更新下载安装失败: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
  logUpdate("info", "自动更新安装完成, 即将重启");
  await relaunch();
}
