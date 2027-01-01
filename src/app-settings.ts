// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 设置批 3/4/6/7 纯逻辑: 导入规则 / 快捷键自定义 / 备份恢复 / 无障碍。
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const set = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

// ── 3 导入规则 ──
export type RenameStrategy = "rename" | "skip";
export const readImportTemplate = () => get("imagefilter-import-template") ?? "";
export const writeImportTemplate = (v: string) => set("imagefilter-import-template", v);
export const readRenameStrategy = (): RenameStrategy =>
  get("imagefilter-rename-strategy") === "skip" ? "skip" : "rename";
export const writeRenameStrategy = (v: RenameStrategy) => set("imagefilter-rename-strategy", v);
export const readOpenLrAfterImport = () => get("imagefilter-open-lr-after-import") === "1";
export const writeOpenLrAfterImport = (v: boolean) => set("imagefilter-open-lr-after-import", v ? "1" : "0");

// ── 4 快捷键自定义(查看器核心动作) ──
export type KeyAction = "prev" | "next" | "zoom" | "close";
export const DEFAULT_KEYMAP: Record<KeyAction, string> = {
  prev: "ArrowLeft", next: "ArrowRight", zoom: "z", close: "Escape",
};
export function readKeymap(): Record<KeyAction, string> {
  try {
    const raw = JSON.parse(get("imagefilter-keymap") ?? "{}");
    return { ...DEFAULT_KEYMAP, ...raw };
  } catch { return { ...DEFAULT_KEYMAP }; }
}
export function writeKeymap(m: Record<KeyAction, string>) {
  set("imagefilter-keymap", JSON.stringify(m));
}
/** 冲突检测: 返回与 action 撞键的另一个动作, 无冲突 null */
export function keyConflict(
  map: Record<KeyAction, string>, action: KeyAction, key: string,
): KeyAction | null {
  const k = key.toLowerCase();
  for (const [a, v] of Object.entries(map) as [KeyAction, string][]) {
    if (a !== action && v.toLowerCase() === k) return a;
  }
  return null;
}

// ── 6 备份恢复: 全部 imagefilter-* 本地设置(含星级) ──
export function exportBackup(): string {
  const data: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith("imagefilter-")) data[k] = localStorage.getItem(k) ?? "";
    }
  } catch {}
  return JSON.stringify({ app: "ImageFilter", version: 1, data }, null, 2);
}
export function importBackup(json: string): number {
  const parsed = JSON.parse(json);
  if (parsed?.app !== "ImageFilter" || typeof parsed.data !== "object") {
    throw new Error("bad backup");
  }
  let n = 0;
  for (const [k, v] of Object.entries(parsed.data as Record<string, unknown>)) {
    if (k.startsWith("imagefilter-") && typeof v === "string") { set(k, v); n++; }
  }
  return n;
}

// ── 7 无障碍 ──
export const readUiScale = () => Number(get("imagefilter-ui-scale") ?? 100) || 100;
export const writeUiScale = (v: number) => set("imagefilter-ui-scale", String(v));
export const readReduceMotion = () => get("imagefilter-reduce-motion") === "1";
export const writeReduceMotion = (v: boolean) => set("imagefilter-reduce-motion", v ? "1" : "0");
export const readHighContrast = () => get("imagefilter-high-contrast") === "1";
export const writeHighContrast = (v: boolean) => set("imagefilter-high-contrast", v ? "1" : "0");
export function applyAccessibility() {
  if (typeof document === "undefined") return;
  const scale = readUiScale();
  (document.body.style as CSSStyleDeclaration & { zoom?: string }).zoom =
    scale === 100 ? "" : String(scale / 100);
  document.documentElement.classList.toggle("high-contrast", readHighContrast());
  document.documentElement.classList.toggle("reduce-motion", readReduceMotion());
}
