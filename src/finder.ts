// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 访达式网格的纯逻辑(排序/分组/选择/路径/重命名校验, 无 React, 可单测)。
// UI 层只负责把事件翻译成这里的参数、把结果渲染出来。
import type { ScannedPhoto } from "./types";

/** 视图模式(与访达 Cmd+1/2/3/4 一一对应, 见 viewModeFromKey)。 */
export type FinderViewMode = "grid" | "list" | "columns" | "gallery";

/** 排序维度。方向固定为"今天的观感": name/type A→Z, date 新→旧, size 大→小, rating 高→低。 */
export type FinderSortBy = "name" | "date" | "size" | "type" | "rating";

/** 分组维度。none = 不分组(单组)。 */
export type FinderGroupBy = "none" | "date" | "type";

export interface FinderGroup {
  /** 稳定键(React key / 折叠状态用), 不要拿它显示。 */
  key: string;
  /**
   * 组标题。date 分组时是可翻译的英文 key("today" / "yesterday" / "thisWeek" /
   * "thisMonth" / "earlier" / "all"), UI 拿它查 i18n; 更早的按年月分组时是
   * "YYYY-MM"(如 "2026-11"), UI 识别这个格式后自行格式化成年/月文案。
   * type 分组时是扩展名大写(如 "JPG"), 无扩展名是 "NO_EXT"(同样走 i18n)。
   */
  label: string;
  items: ScannedPhoto[];
}

export interface PathSegment {
  label: string;
  /** 从根到这一段的完整路径, 点击面包屑时直接导航到它。 */
  path: string;
}

/** 小写扩展名(不带点)。无扩展名 / 点文件(".hidden")/ 尾随点("a.")都返回 ""。 */
function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return "";
  return fileName.slice(dot + 1).toLowerCase();
}

/**
 * 名称比较: 数字感知自然排序(IMG2 < IMG10), 大小写不敏感。
 * 仅大小写不同的同名再按原样比一次, 保证结果确定不随输入顺序漂移。
 */
function compareNames(a: ScannedPhoto, b: ScannedPhoto): number {
  const natural = a.fileName.localeCompare(b.fileName, undefined, {
    numeric: true,
    sensitivity: "base",
  });
  if (natural !== 0) return natural;
  if (a.fileName !== b.fileName) return a.fileName < b.fileName ? -1 : 1;
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return 0;
}

/**
 * 照片比较器(给 Array.sort 用)。ratings 是 path → 星级(未评分按 0)。
 * 主键同值时一律名称兜底, 排序结果与输入顺序无关。
 */
export function comparePhotos(
  a: ScannedPhoto,
  b: ScannedPhoto,
  sortBy: FinderSortBy,
  ratings: Record<string, number>,
): number {
  switch (sortBy) {
    case "name":
      return compareNames(a, b);
    case "date":
      return b.modifiedAt - a.modifiedAt || compareNames(a, b);
    case "size":
      return b.fileSize - a.fileSize || compareNames(a, b);
    case "type": {
      // 无扩展名("" 最小)排最前, 与现有 App.tsx 的 type 排序同口径
      const ea = extensionOf(a.fileName);
      const eb = extensionOf(b.fileName);
      return ea.localeCompare(eb) || compareNames(a, b);
    }
    case "rating":
      return (ratings[b.path] ?? 0) - (ratings[a.path] ?? 0) || compareNames(a, b);
  }
}

// ── 分组 ─────────────────────────────────────────────────────────────

const DATE_GROUP_ORDER = ["today", "yesterday", "thisWeek", "thisMonth"] as const;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** date 分组的键: 近期四个固定桶, 更早按 "YYYY-MM", 时间无效归 "earlier"。 */
function dateGroupKey(modifiedAt: number, now: Date): string {
  if (!Number.isFinite(modifiedAt) || modifiedAt <= 0) return "earlier";
  const todayStart = startOfDay(now);
  const dayMs = 24 * 60 * 60 * 1000;
  // 未来时间(时钟偏差/相机时间快)按今天算, 不单独成组
  if (modifiedAt >= todayStart) return "today";
  if (modifiedAt >= todayStart - dayMs) return "yesterday";
  // 本周 = 本周一 00:00 起(周一为一周之首); 昨天已在上面先命中, 不会被吞
  const mondayOffset = (now.getDay() + 6) % 7;
  if (modifiedAt >= todayStart - mondayOffset * dayMs) return "thisWeek";
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  if (modifiedAt >= monthStart) return "thisMonth";
  const d = new Date(modifiedAt);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${d.getFullYear()}-${mm}`;
}

/**
 * 把照片分组。组内保持输入顺序(调用方先排序再分组)。
 * 空输入返回 []。none 返回单组(key/label 都是 "all", UI 应隐藏组标题)。
 * now 可注入是为了可测, UI 不传即用当前时间。
 */
export function groupPhotos(
  photos: ScannedPhoto[],
  groupBy: FinderGroupBy,
  now: Date = new Date(),
): FinderGroup[] {
  if (photos.length === 0) return [];
  if (groupBy === "none") {
    return [{ key: "all", label: "all", items: [...photos] }];
  }

  const buckets = new Map<string, ScannedPhoto[]>();
  for (const photo of photos) {
    const key =
      groupBy === "date"
        ? dateGroupKey(photo.modifiedAt, now)
        : extensionOf(photo.fileName).toUpperCase() || "NO_EXT";
    const bucket = buckets.get(key);
    if (bucket) bucket.push(photo);
    else buckets.set(key, [photo]);
  }

  let keys: string[];
  if (groupBy === "date") {
    const fixed = DATE_GROUP_ORDER.filter((k) => buckets.has(k));
    const months = [...buckets.keys()]
      .filter((k) => /^\d{4}-\d{2}$/.test(k))
      .sort()
      .reverse(); // 年月新→旧
    keys = [...fixed, ...months, ...(buckets.has("earlier") ? ["earlier"] : [])];
  } else {
    keys = [...buckets.keys()].sort((x, y) => {
      if (x === "NO_EXT") return 1; // 无扩展名垫底
      if (y === "NO_EXT") return -1;
      return x.localeCompare(y);
    });
  }
  return keys.map((key) => ({ key, label: key, items: buckets.get(key)! }));
}

// ── 选择 ─────────────────────────────────────────────────────────────

/**
 * 点击选择(访达语义)。orderedPaths 是当前显示顺序, anchor 是上次点击的锚点。
 * - 单击: 只选它, 锚点移到它
 * - Ctrl+单击: 切换它的选中态, 锚点移到它
 * - Shift+单击: 选中锚点到它之间的整段(替换现有选择), 锚点保留不动,
 *   这样连续 Shift 点不同位置可以反复调整范围
 * - Ctrl+Shift+单击: 整段并入现有选择, 锚点保留
 * 锚点缺失/不在列表里时 Shift 退化为普通(或 Ctrl)单击。不修改 current。
 */
export function selectionForClick(
  current: Set<string>,
  orderedPaths: string[],
  path: string,
  mods: { ctrl: boolean; shift: boolean },
  anchor: string | null,
): { next: Set<string>; anchor: string } {
  if (mods.shift && anchor !== null) {
    const from = orderedPaths.indexOf(anchor);
    const to = orderedPaths.indexOf(path);
    if (from !== -1 && to !== -1) {
      const [lo, hi] = from <= to ? [from, to] : [to, from];
      const range = orderedPaths.slice(lo, hi + 1);
      const next = mods.ctrl ? new Set([...current, ...range]) : new Set(range);
      return { next, anchor };
    }
    // 锚点或目标不在当前列表(筛选后残留等): 落到下面的普通处理
  }
  if (mods.ctrl) {
    const next = new Set(current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    return { next, anchor: path };
  }
  return { next: new Set([path]), anchor: path };
}

/**
 * 框选结果。hitPaths 是框住的路径, base 是框选开始前的选择。
 * additive(Ctrl 按住框选)时并入 base, 否则只保留框住的。
 * hitPaths 里不在 orderedPaths 的(已滚出/被筛掉的残留)会被滤掉;
 * base 原样保留, 清理残留是调用方的事。
 */
export function marqueeSelect(
  orderedPaths: string[],
  hitPaths: Set<string>,
  base: Set<string>,
  additive: boolean,
): Set<string> {
  const ordered = new Set(orderedPaths);
  const hits = [...hitPaths].filter((p) => ordered.has(p));
  return additive ? new Set([...base, ...hits]) : new Set(hits);
}

/**
 * 首字母/前缀跳转(访达里直接敲文件名开头)。从 fromIndex 的下一个开始
 * 循环查找第一个 fileName 以 prefix 开头(大小写不敏感)的路径,
 * 绕一圈找不到返回 null。fromIndex 传 -1 表示从头找;
 * 当前项本身是唯一匹配时绕一圈会重新命中它。prefix 为空返回 null。
 */
export function typeSelect(
  orderedPaths: string[],
  fileNames: Map<string, string> | Record<string, string>,
  prefix: string,
  fromIndex: number,
): string | null {
  if (prefix === "" || orderedPaths.length === 0) return null;
  const needle = prefix.toLowerCase();
  const nameOf = (p: string): string | undefined =>
    fileNames instanceof Map ? fileNames.get(p) : fileNames[p];
  const n = orderedPaths.length;
  for (let i = 1; i <= n; i++) {
    const path = orderedPaths[(((fromIndex + i) % n) + n) % n];
    const name = nameOf(path);
    if (name !== undefined && name.toLowerCase().startsWith(needle)) return path;
  }
  return null;
}

// ── 路径 ─────────────────────────────────────────────────────────────

/**
 * 路径拆成面包屑段。Windows 盘符/反斜杠、正斜杠、UNC(\\server\share)、
 * POSIX 绝对路径、相对路径都支持; 混合分隔符时输出统一用反斜杠
 * (只要出现过反斜杠), 否则用正斜杠。尾随分隔符忽略, 空串返回 []。
 * 例: "C:\\Users\\hsu" → [{C:, C:\}, {Users, C:\Users}, {hsu, C:\Users\hsu}]
 */
export function pathSegments(path: string): PathSegment[] {
  if (path === "") return [];
  const sep = path.includes("\\") ? "\\" : "/";

  // UNC: \\server\share\dir —— server+share 合成根段
  const unc = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(path);
  if (unc && sep === "\\") {
    const root = `\\\\${unc[1]}\\${unc[2]}`;
    const rest = path.slice(unc[0].length).split(/[\\/]+/).filter(Boolean);
    const segments: PathSegment[] = [{ label: root, path: `${root}\\` }];
    let acc = root;
    for (const part of rest) {
      acc = `${acc}\\${part}`;
      segments.push({ label: part, path: acc });
    }
    return segments;
  }

  const drive = /^([a-zA-Z]:)(?=[\\/]|$)/.exec(path);
  const parts = path
    .slice(drive ? drive[0].length : 0)
    .split(/[\\/]+/)
    .filter(Boolean);

  const segments: PathSegment[] = [];
  let acc: string;
  if (drive) {
    acc = `${drive[1]}${sep}`;
    segments.push({ label: drive[1], path: acc });
  } else if (path.startsWith("/") || path.startsWith("\\")) {
    acc = sep;
    segments.push({ label: sep, path: sep });
  } else {
    acc = "";
  }
  for (const part of parts) {
    acc = acc === "" || acc.endsWith(sep) ? `${acc}${part}` : `${acc}${sep}${part}`;
    segments.push({ label: part, path: acc });
  }
  return segments;
}

/** 父目录路径; 已是根(盘符根 / "/" / 单段相对路径)时返回 null。 */
export function parentPath(path: string): string | null {
  const segments = pathSegments(path);
  if (segments.length < 2) return null;
  return segments[segments.length - 2].path;
}

// ── 重命名校验 ───────────────────────────────────────────────────────

// Windows 保留设备名(带任意扩展名也保留, 如 con.txt)
const RESERVED_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

/**
 * 新文件名校验(按 Windows 规则, IF 只做 Windows)。
 * reason 是稳定错误码, UI 拿它查 i18n 文案:
 * "empty"(空/全空格) "separator"(含 / 或 \) "invalidChar"(< > : " | ? * 或控制字符)
 * "trailingDotOrSpace"(以点或空格结尾, Windows 会悄悄截掉) "reserved"(CON/PRN 等保留名)
 * "tooLong"(超过 255 字符)。与旧名完全相同视为无操作, 直接 ok。
 */
export function validateNewName(
  name: string,
  oldName: string,
): { ok: true } | { ok: false; reason: string } {
  if (name === oldName) return { ok: true };
  if (name.trim() === "") return { ok: false, reason: "empty" };
  if (name.includes("/") || name.includes("\\")) return { ok: false, reason: "separator" };
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) return { ok: false, reason: "invalidChar" };
  if (name.endsWith(".") || name.endsWith(" ")) {
    return { ok: false, reason: "trailingDotOrSpace" };
  }
  const stem = name.split(".")[0].toUpperCase();
  if (RESERVED_NAMES.has(stem)) return { ok: false, reason: "reserved" };
  if (name.length > 255) return { ok: false, reason: "tooLong" };
  return { ok: true };
}

// ── 视图快捷键 ───────────────────────────────────────────────────────

/** 数字键切视图(访达 Cmd+1 图标 / 2 列表 / 3 分栏 / 4 画廊), 其他键返回 null。 */
export function viewModeFromKey(key: string): FinderViewMode | null {
  switch (key) {
    case "1":
      return "grid";
    case "2":
      return "list";
    case "3":
      return "columns";
    case "4":
      return "gallery";
    default:
      return null;
  }
}
