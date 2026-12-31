// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback, memo } from "react";
import { createPortal } from "react-dom";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { PixelMenu, SEPARATOR, type MenuItem } from "./contextmenu";
import { FloatingPanel } from "./panel";
import { PhotoViewer } from "./viewer";
import { useScanner } from "./useScanner";
import { logInfo } from "./frontend-log";
import { useLocalStorageBoolean, useLocalStorageSetting } from "./hooks/use-local-storage-setting";
import { TitleBar } from "./components/title-bar";
import { MacPermissionGuide } from "./components/macos-permission-guide";
import { PairingDialogHost } from "./components/pairing-dialog";
import { SyncDialogHost } from "./components/sync-dialog";
import { ExifPanel } from "./components/exif-panel";
import { WelcomeGuide } from "./components/welcome-guide";
import { ScrollFadeZone } from "./components/scroll-fade-zone";
import { FolderTreeItem } from "./components/folder-tree-item";
import { Tip } from "./components/tip";
import { PhotoCard } from "./components/photo-card";
import {
  osDefaultGlass,
  micaUnsupported as isMicaUnsupported,
  type OsCapabilities,
} from "./os-capability";
import { PhotoToolbar } from "./components/photo-toolbar";
import { FinderBar, FinderListView, FinderColumnsView, FinderGalleryView, QuickLook, type FinderHandlers } from "./components/finder-views";
import { comparePhotos, groupPhotos, selectionForClick, marqueeSelect, typeSelect, parentPath, validateNewName, viewModeFromKey, type FinderGroupBy, type FinderViewMode } from "./finder";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ImportBar } from "./components/import-bar";
import { LrcProgressDialog } from "./components/lrc-progress-dialog";
import { ShortcutSheet } from "./components/shortcut-sheet";
import { ImportReportDialog } from "./components/import-report-dialog";
import { ExportPicksDialog } from "./components/export-picks-dialog";
import { UpdateDialogHost } from "./components/update-dialog";
import { isShortcutSheetKey } from "./shortcuts";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "./components/ui/dialog";
// ═══════════════════════════════════════════════════════════════════
// 🎨 图标约定: 本项目所有图标一律使用 bytedance/IconPark (@icon-park/react)
//    参考: https://github.com/bytedance/IconPark
//    用法: import { 图标名 } from "@icon-park/react"
//    规范: outline 为默认, filled 只给选中/实心语义(星级); 尺寸 12/14/16 三档
//    (占位大图 20), strokeWidth 统一 4。细则见 index.css 的 .i-icon 注释。
//    请不要混用 emoji/文字符号(★✓▶▾ 等)冒充图标
// ═══════════════════════════════════════════════════════════════════
import { Disk, DiskOne, FolderClose, Movie, Rotate } from "@icon-park/react";
import type { ScannedPhoto, AnalysisResult, FlagFilter, FolderNode } from "./types";
import type { Patch } from "./undo";
import { xmpErrKey, type XmpNotice } from "./xmp";
import { lrcErrKey, type LrcNotice } from "./lightroom";
import { animateSpring, prefersReducedMotion, MOTION_TUNING, type SpringHandle } from "./motion/spring";
import { edgeSpringConfigs, flipDelta, rectChanged, shouldSnapMorph, toastTransform, type Rect } from "./motion/geometry";

/**
 * 撤销/重做的 toast 文案。
 * 在 App 里生成而不是在 useScanner 里: hook 不该依赖 i18n 文案,
 * 且文案必须随语言切换即时变化(不能在入栈时预格式化)。
 * ⚠️ 插值一律**单括号** {n}: i18n/index.ts 把 prefix/suffix 改成了 { 与 },
 * 写成 i18next 官方文档那种双括号会原样显示(会话 ② 踩过, docs 前置约束 5)。
 */
function patchToast(t: TFunction, p: Patch, kind: "undo" | "redo"): string {
  const verb = kind === "undo" ? t("toast.undo") : t("toast.undoRedo");
  let what: string;
  if (p.kind === "rating") {
    what = t("toast.ratingChange", { prev: p.prev, next: p.next });
  } else {
    what = t("toast.selectionChange", { n: p.next.length });
  }
  return `${verb}：${what}`;
}

/** 在已加载的目录树里找当前文件夹节点；找不到 = 不是叶子/还没加载。 */
function findFolderNode(root: FolderNode | null, path: string): FolderNode | null {
  if (!root) return null;
  if (root.path === path) return root;
  for (const child of root.children) {
    const hit = findFolderNode(child, path);
    if (hit) return hit;
  }
  return null;
}

/**
 * Phase 5 · XMP 边车的一次性提示文案(与 patchToast 同理: 在 App 里生成, 不放进 hook)。
 * 错误码来自 Rust 的闭集, 这里再白名单校验一次(xmpErrKey), 未知码落到 unknown。
 */
function xmpNoticeText(t: TFunction, n: XmpNotice): string {
  const reason = t(`xmp.err.${xmpErrKey(n.code)}`);
  if (n.kind === "downgraded") return t("xmp.toastDowngraded", { reason });
  if (n.kind === "overflow") return t("xmp.toastQueueOverflow", { n: n.n });
  return t("xmp.toastFailed", { reason });
}

/**
 * Phase 7 · Lightroom 发送失败的一次性提示文案(同 xmpNoticeText 的纪律:
 * 在 App 里用 i18n 拼, hook 只给闭集错误码)。
 */
function lrcNoticeText(t: TFunction, n: LrcNotice): string {
  const reason = t(`lrc.err.${lrcErrKey(n.code)}`, { n: n.n });
  return t("lrc.toastFailed", { reason });
}

/**
 * ③ 分析结果筛选: **没分析过的照片一律不算命中**(docs 4.2) ——
 * 所以"只看模糊"在还没分析时会得到空网格, 必须靠网格顶部的"还有 N 张未分析"提示兜底。
 * duplicate 用 `duplicateGroup != null`(兼容后端旧版的 null): **包含"最佳"那张**
 * (它卡片上显示"最佳"徽标而不是"重复", 筛选口径与徽标口径不同, 有意如此, docs 4.5)。
 */
function matchesFlag(a: AnalysisResult | undefined, flag: FlagFilter): boolean {
  if (flag === "all") return true;
  if (!a) return false;
  if (flag === "blurry") return !!a.isBlurry;
  if (flag === "over") return !!a.isOverexposed;
  if (flag === "under") return !!a.isUnderexposed;
  if (flag === "duplicate") return a.duplicateGroup != null;
  return !!a.isBestInGroup; // best
}

/**
 * 照片网格项 — memoized 组件:
 * 所有事件处理器收进 useCallback, 配合 App 传入的稳定回调,
 * 使缩略图/评分/勾选变化时只重渲染受影响的卡片, 而非整表重渲染
 *
 * ⚠️ Phase 4(4.4-A): 这里**不再**给每张卡片包一个 PixelMenu。
 * 右键菜单项依赖 selectedPaths(如"导入选中 N 张"), 每张卡片各拿一份
 * props 就等于"任何一次勾选都让所有卡片换 props" → 双层 memo 全废。
 * 现在整块网格共用一个菜单, 右键时由 onCtx(photo) 记下目标(见 App 里那层 PixelMenu)。
 */
/** "扫描目录结构..." 的延迟阈值(ms)。见 App 里 showScanning 那段注释的实测依据。 */
const SCAN_HINT_DELAY_MS = 150;

const PhotoGridItem = memo(function PhotoGridItem({
  photo, thumbnail, isSelected, isChecked, selectionActive, isFocused, fit, analysis, rating,
  onToggle, onToggleDirect, onRate, onOpenViewer, onFocus, onCtx, loadThumb, dragPaths,
}: {
  photo: ScannedPhoto;
  thumbnail?: string;
  isSelected: boolean;
  isChecked: boolean;
  selectionActive: boolean;
  isFocused: boolean;
  fit: "fit" | "fill";
  analysis?: AnalysisResult;
  rating?: number;
  onToggle: (path: string, mods: { ctrlKey: boolean; shiftKey: boolean }) => void;
  onToggleDirect: (path: string) => void;
  onRate: (path: string, stars: number) => void;
  onOpenViewer: (photo: ScannedPhoto, rect: { x: number; y: number; w: number; h: number; aspect?: number }) => void;
  onFocus: (photo: ScannedPhoto) => void;
  onCtx: (photo: ScannedPhoto) => void;
  loadThumb: (path: string) => void;
  dragPaths: string[];
}) {
  const thumbLoaded = useRef(false);

  const markLoaded = useCallback(() => {
    if (thumbLoaded.current) return;
    thumbLoaded.current = true;
    loadThumb(photo.path);
  }, [photo, loadThumb]);

  const handleActivate = useCallback((mods: { ctrlKey: boolean; shiftKey: boolean }) => {
    onToggle(photo.path, mods);
    markLoaded();
  }, [photo, onToggle, markLoaded]);

  const handleToggleDirect = useCallback(() => {
    onToggleDirect(photo.path);
    markLoaded();
  }, [photo, onToggleDirect, markLoaded]);

  const handleOpen = useCallback((rect: { x: number; y: number; w: number; h: number; aspect?: number }) => {
    onOpenViewer(photo, rect);
  }, [photo, onOpenViewer]);

  const handleFocus = useCallback(() => {
    markLoaded();
    onFocus(photo);
  }, [photo, markLoaded, onFocus]);

  const handleRate = useCallback((s: number) => onRate(photo.path, s), [photo, onRate]);
  const handleCtx = useCallback(() => onCtx(photo), [photo, onCtx]);

  return (
    <PhotoCard
      photo={photo}
      thumbnail={thumbnail}
      isSelected={isSelected}
      isChecked={isChecked}
      selectionActive={selectionActive}
      isFocused={isFocused}
      fit={fit}
      analysis={analysis}
      rating={rating}
      onActivate={handleActivate}
      onToggleDirect={handleToggleDirect}
      onOpen={handleOpen}
      onFocusCard={handleFocus}
      onRate={handleRate}
      onContextMenu={handleCtx}
      onDragStartCard={(e) => {
        e.dataTransfer.setData("application/x-if-photos", JSON.stringify(dragPaths));
        e.dataTransfer.effectAllowed = "move";
      }}
    />
  );
});

function App({ osCapabilities }: { osCapabilities: OsCapabilities }) {
  const { t } = useTranslation();
  // 目录树里的数量显示开关。默认开; 只影响显示, 不影响扫描/计数。
  const [showCounts, setShowCounts] = useLocalStorageBoolean("imagefilter-show-counts", true);
  // 缩略图显示: fit = 完整构图(默认), fill = 填满方形格子
  const [gridFitRaw, setGridFit] = useLocalStorageSetting<"fit" | "fill">("imagefilter-grid-fit", "fit");
  const gridFit: "fit" | "fill" = gridFitRaw === "fill" ? "fill" : "fit";
  // 网格的 roving tabindex: 当前键盘落点(文件路径)
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const {
    drives,
    selectedDrive,
    folderTree,
    activeFolder,
    photos,
    selectedPhoto,
    thumbnails,
    browsing,
    loadingFolder,
    detectDrives,
    browseDrive,
    loadFolder,
    loadThumbnail,
    loadExif,
    setSelectedPhoto,
    analyzing,
    analysis,
    analysisNotice,
    runAnalysis,
    stopAnalysis,
    ratings,
    setRating,
    sortBy,
    setSortBy,
    starFilter,
    setStarFilter,
    flagFilter,
    setFlagFilter,
    sortDir,
    setSortDir,
    importing,
    importProgress,
    importDone,
    importError,
    importResult,
    importReport,
    setImportReport,
    // Phase 6 / 6.1: 导入历史(列表 + 总数 + 加载入口), 只透传给 ImportBar 里的历史对话框
    importHistory,
    // Phase 6 / 6.2: 命名方案(下拉 + 另存为), 只透传给高级选项面板
    importScheme,
    customFolder,
    setCustomFolder,
    useCustomFolder,
    setUseCustomFolder,
    destDir,
    selectedPaths,
    handlePhotoClick,
    applyFinderSelection,
    selectAll,
    clearSelection,
    folderRule,
    fileRule,
    setFolderRule,
    setFileRule,
    pickDestDir,
    startImport,
    pickExportDest,
    runExport,
    preloadFull,
    togglePreloadFull,
    autoAdvance,
    toggleAutoAdvance,
    undo,
    redo,
    lastUndoPath,
    // Phase 5: XMP 边车
    xmpMode,
    setXmpMode,
    xmpAskPending,
    resolveXmpAsk,
    xmpStatus,
    xmpNotice,
    // Phase 7: Lightroom 衔接
    lrcProbe,
    probeLightroom,
    lrcMode,
    setLrcMode,
    lrcSending,
    lrcSent,
    lrcNotice,
    importToLightroom,
    lrcAlreadyRunning,
    setLrcAlreadyRunning,
    forceCloseLightroomAndRetry,
    lrcPhase,
  } = useScanner();

  // 图片查看器: viewerIndex=null 关闭, 数字=打开第N张
  // 注意: 必须声明在下面的键盘快捷键 effect 之前 —— 该 effect 的依赖数组在渲染时
  // 会被急切求值, 声明放在后面会触发 TDZ(ReferenceError: Cannot access before initialization)
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [viewerOrigin, setViewerOrigin] = useState<{ x: number; y: number; w: number; h: number; aspect?: number } | undefined>(undefined);
  // 快捷键速查(? / F1)与精选导出对话框的开关
  const [shortcutSheetOpen, setShortcutSheetOpen] = useState(false);
  // 访达式浏览(feat/finder-grid): 视图/分组记住偏好, Quick Look/重命名/剪贴板/待确认移动
  const [viewModeRaw, setViewMode] = useLocalStorageSetting<FinderViewMode>("imagefilter-finder-view", "grid");
  const viewMode: FinderViewMode = (["grid","list","columns","gallery"] as const).includes(viewModeRaw) ? viewModeRaw : "grid";
  const [groupByRaw, setGroupBy] = useLocalStorageSetting<FinderGroupBy>("imagefilter-finder-group", "none");
  const groupBy: FinderGroupBy = (["none","date","type"] as const).includes(groupByRaw) ? groupByRaw : "none";
  const [quickLook, setQuickLook] = useState(false);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [clipboardPaths, setClipboardPaths] = useState<string[]>([]);
  const [pendingMove, setPendingMove] = useState<{ paths: string[]; dest: string } | null>(null);
  const [lastMove, setLastMove] = useState<{ pairs: { src: string; dest: string }[] } | null>(null);
  const finderAnchorRef = useRef<string | null>(null);
  const typeBufferRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [exportPicksOpen, setExportPicksOpen] = useState(false);

  // ? / F1 开关速查。捕获阶段监听: 查看器打开时 Esc 必须先关速查而不是关查看器,
  // 冒泡阶段的话 viewer 的 window 监听会同时收到 Esc 把查看器一起关掉。
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inField = tag === "INPUT" || tag === "TEXTAREA";
      if (shortcutSheetOpen && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShortcutSheetOpen(false);
        return;
      }
      if (isShortcutSheetKey({
        key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, inField,
      })) {
        e.preventDefault();
        e.stopPropagation();
        setShortcutSheetOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [shortcutSheetOpen]);

  // 切换文件夹时关闭查看器: photos 会被整体替换, 查看器不能继续持有旧列表的索引
  useEffect(() => {
    setViewerIndex(null);
  }, [activeFolder]);

  // 弹出提示浮窗
  //
  // Phase 7 · 「导入到 LrC」的模态进度框是否显示。
  // 链一开始就自动弹出(chains 进入 importing/launching); 用户点"在后台继续"或按 Esc
  // 只把这一层的 open 关掉 —— 下一次 phase 变化时 effect 会按当前 phase 重新算,
  // 所以**手动关闭不会被这个 effect 又弹回来**(它只依赖 lrcPhase, 关闭不改变 lrcPhase)。
  const [lrcProgressOpen, setLrcProgressOpen] = useState(false);
  useEffect(() => {
    setLrcProgressOpen(lrcPhase !== "idle");
  }, [lrcPhase]);
  // (位置在 Ctrl+Z effect 之前: 那个 effect 的依赖数组会被急切求值, showToast 若是
  //  const 声明在后面就触发 TDZ — 与 viewerIndex 是同一条纪律)
  type ToastTone = "success" | "error" | "info";
  // visible 与 text 分开: 消失动画期间文案保留(旧实现先清空文案再淡出,
  // 看到的是一个空盒子在缩)。seq 让同文案连发也能重新弹跳。
  const [toast, setToast] = useState<{ text: string; tone: ToastTone; visible: boolean; seq: number } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const toastRef = useRef<HTMLDivElement | null>(null);
  const toastHandleRef = useRef<SpringHandle | null>(null);
  const toastWasVisibleRef = useRef(false);
  // ms 默认 1200(既有手感不变); 失败提示传 4000 —— "写入 .xmp 失败：存储卡处于写保护（只读）"
  // 这类长文案 1.2s 读不完(会话 ② 已记录)。tone 只影响配色；文案本身仍要说清成功/失败。
  const showToast = (msg: string, ms = 1200, tone: ToastTone = "info") => {
    setToast((prev) => ({ text: msg, tone, visible: true, seq: (prev?.seq ?? 0) + 1 }));
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast((prev) => (prev ? { ...prev, visible: false } : prev));
    }, ms);
  };
  // toast 形变弹簧: 入场 bouncy 拉伸落定, 出场 snappy 收回;
  // 新 toast 打断出场时继承速度反向, 已在场时给一个冲量再弹一下。
  useEffect(() => {
    const el = toastRef.current;
    if (!toast || !el) return;
    const prev = toastHandleRef.current;
    const from = prev && !prev.done ? prev.value[0] : toastWasVisibleRef.current ? 1 : 0;
    const velocity = prev && !prev.done
      ? prev.velocity[0]
      : toast.visible && toastWasVisibleRef.current ? 3 : 0;
    prev?.stop();
    toastWasVisibleRef.current = toast.visible;
    toastHandleRef.current = animateSpring({
      from: [from],
      to: [toast.visible ? 1 : 0],
      config: toast.visible ? "bouncy" : "snappy",
      velocity: [velocity],
      restEps: 0.001,
      decorative: true,
      onUpdate: ([p]) => {
        const tr = toastTransform(p);
        el.style.opacity = String(tr.opacity);
        el.style.visibility = tr.opacity <= 0.01 && !toast.visible ? "hidden" : "visible";
        el.style.transform = `translate(-50%, ${tr.translateY}px) scale(${tr.scaleX}, ${tr.scaleY})`;
      },
    });
  }, [toast]);

  // Phase 5: 边车的一次性提示(档位降级/写入失败/队列溢出)。
  // hook 只给"发生了什么"(notice.seq 保证每次都重新触发), 文案在这里用 i18n 拼。
  useEffect(() => {
    if (!xmpNotice) return;
    showToast(xmpNoticeText(t, xmpNotice), 4000, xmpNotice.kind === "failed" ? "error" : "info");
    // 只依赖 notice 本身: seq 变了就是一次新提示
  }, [xmpNotice]);

  // AI 分析结束提示: 徽标只在有问题时出现, 全正常时不弹一句汇总,
  // 用户会以为分析没输出(实机反馈)。失败同样要明说, 不能只打 console。
  useEffect(() => {
    if (!analysisNotice) return;
    if (analysisNotice.kind === "failed") {
      showToast(t("grid.analysisFailed", { reason: analysisNotice.reason }), 4000, "error");
      return;
    }
    const s = analysisNotice.summary;
    const allClean = s.received > 0 && s.clean === s.received;
    showToast(
      allClean
        ? t("grid.analysisDoneClean", { n: s.received })
        : t("grid.analysisDone", {
            n: s.received, blurry: s.blurry, over: s.overexposed,
            under: s.underexposed, dup: s.duplicate, best: s.best,
          }),
      4000,
      allClean ? "success" : "info",
    );
    // 只依赖 notice 本身: seq 变了就是一次新提示
  }, [analysisNotice]);

  // Phase 7: Lightroom 发送失败提示(成功提示走 ImportBar 里的常驻行, 不用 toast ——
  // 它需要同时说明"发的是哪个文件夹"和"还有 N 个文件夹没发", 一句话 toast 装不下)。
  useEffect(() => {
    if (!lrcNotice) return;
    showToast(lrcNoticeText(t, lrcNotice), 4000, "error");
  }, [lrcNotice]);

  // Disable browser default context menu
  useEffect(() => {
    const handler = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", handler);
    return () => window.removeEventListener("contextmenu", handler);
  }, []);

  // 屏蔽 Ctrl+A 全选文本（输入框内除外）+ Phase 2 的 Ctrl+Z / Ctrl+Shift+Z 撤销重做
  // 两者共用同一份"输入框豁免"判断, 合并成一个监听器, 少一个 window 事件回调。
  //
  // ⚠️ 依赖数组必须含 viewerIndex(与下面快捷键 effect 同一个坑, 交接 §5-7):
  // 否则查看器打开后闭包里的值仍是 null, 会出现 App 与 viewer 双重撤销 ——
  // 一次 Ctrl+Z 撤两步。查看器内的撤销由 viewer 自己的 handler 处理。
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inField = tag === "INPUT" || tag === "TEXTAREA"; // 输入框内交给浏览器原生撤销
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      const key = e.key.toLowerCase();
      if (mod && key === "a") {
        if (!inField) e.preventDefault();
        return;
      }
      if (mod && key === "z") {
        if (inField || viewerIndex !== null) return;
        const done = e.shiftKey ? redo() : undo();
        // 只有真的撤销/重做了才 preventDefault: 空栈时把 Ctrl+Z 让给浏览器,
        // 避免"明明什么都没撤, 却把原生撤销也吃掉了"
        if (done) {
          e.preventDefault();
          showToast(patchToast(t, done, e.shiftKey ? "redo" : "undo"));
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [viewerIndex, undo, redo, t]);

  useEffect(() => {
    detectDrives();
    // 插卡即时响应: 后端 Windows 设备事件 drives-changed 触发刷新;
    // 30 秒轮询只作兜底(非 Windows / 事件丢失时)。
    const timer = setInterval(detectDrives, 30000);
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) => listen("drives-changed", () => { void detectDrives(); }))
      .then((fn) => { if (cancelled) fn(); else unlisten = fn; })
      .catch(() => { /* 浏览器探针环境无 Tauri, 忽略 */ });
    return () => { cancelled = true; clearInterval(timer); unlisten?.(); };
  }, [detectDrives]);

  // Keyboard shortcuts: J=rate3, X=rate0, 1-5=star (查看器打开时不处理, 交给viewer)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (viewerIndex !== null) return;
      if (!selectedPhoto || e.target instanceof HTMLInputElement) return;
      const key = e.key.toLowerCase();
      // 带 Ctrl/Alt/Meta 的数字不打星: 以前 Ctrl/Alt+1-5 是颜色标签(已下线),
      // 现在若落进下面的 plain 1-5, 用户按旧习惯按 Ctrl+2 就会误打 2 星。
      if ((e.ctrlKey || e.altKey || e.metaKey) && key >= "0" && key <= "5") return;
      if (key === "j") setRating(selectedPhoto.path, 3);
      else if (key === "x") setRating(selectedPhoto.path, 0);
      else if (key >= "1" && key <= "5") setRating(selectedPhoto.path, Number(key));
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
    // viewerIndex 必须进依赖: 否则查看器打开后闭包里的值仍是旧值(null),
    // 本处理器会与 viewer 自己的快捷键同时触发, 把"选中的那张"也改掉星级
  }, [selectedPhoto, setRating, viewerIndex]);

  // Sort + filter photos —— 两个维度**叠加(交集)**, 顺序只按"短路成本"排:
  //   ① 星级(一次数值比较, 最便宜) → ② 分析(取对象+多字段, 最贵)
  //   → ③ 排序(必须在所有筛选之后, 否则白排被丢掉的项) → ④ 方向
  // 顺序不影响结果(都是 AND), 只影响性能; 方向放在最后是为了不做"3 键 × 2 方向"六个比较器。
  const sortedPhotos = useMemo(() => {
    let list = [...photos];
    // ① 星级: 0=全部, 1-5=≥N星(保持既有语义)
    if (starFilter > 0) {
      list = list.filter((p) => (ratings[p.path] || 0) >= starFilter);
    }
    // ② 分析结果: all=不过滤; 其余一律"有分析结果且命中"(matchesFlag 里有注释)
    if (flagFilter !== "all") {
      list = list.filter((p) => matchesFlag(analysis[p.path], flagFilter));
    }
    // ③ 排序: asc = "今天的观感"(name/type A→Z, date 新→旧), desc = 反转比较器。
    // 刻意不把 asc 理解成字面"旧→新": 否则第一次切到日期排序就会觉得"排序反了"(docs 4.5)。
    const cmp = (a: ScannedPhoto, b: ScannedPhoto): number => comparePhotos(a, b, sortBy, ratings);
    list.sort(sortDir === "desc" ? (a, b) => -cmp(a, b) : cmp);
    return list;
  }, [photos, sortBy, sortDir, starFilter, flagFilter, ratings, analysis]);

  // ── Phase 4 · 分析范围(选区优先) ─────────────────────────────────────
  // scope 一份定义、三处共用(工具栏按钮文案 / "未分析"提示的 N / 提示按钮要分析的对象),
  // 数字才会永远对得上。与 photos 取交集: selectedPaths 可能还留着上一个设备的残留路径
  // (browseDrive 不清选择集是既有行为, 本 Phase 不改它, docs 4.2)。
  const selectionScope = useMemo(() => {
    const inFolder = new Set(photos.map((p) => p.path));
    return [...selectedPaths].filter((p) => inFolder.has(p));
  }, [photos, selectedPaths]);
  const analysisScope = useMemo(
    () => (selectionScope.length > 0 ? selectionScope : photos.map((p) => p.path)),
    [selectionScope, photos],
  );

  // "未分析"提示: 四个条件同时成立才显示(docs 4.2)
  const pendingAnalysis = useMemo(
    () => analysisScope.filter((p) => !analysis[p]),
    [analysisScope, analysis],
  );
  const showPendingHint =
    flagFilter !== "all" && photos.length > 0 && !analyzing && pendingAnalysis.length > 0;

  // 筛选后 0 命中的兜底: 只有"还没分析"的提示盖不住"全分析完但 0 命中"这一支。
  // 与"未分析"提示互斥(!showPendingHint): 后者已经解释了为什么是空的,
  // 两条横幅一起弹只是噪音。
  const anyFilterActive = starFilter > 0 || flagFilter !== "all";
  const showNoMatch =
    photos.length > 0 && sortedPhotos.length === 0 && anyFilterActive && !showPendingHint;
  // 清筛选: 筛选复位, **不动排序方式与方向**(用户没要求把排序也重置)
  const clearFilters = useCallback(() => {
    setStarFilter(0);
    setFlagFilter("all");
  }, [setStarFilter, setFlagFilter]);

  // Context menu — tracks which photo was right-clicked for menu items
  const [ctxTarget, setCtxTarget] = useState<ScannedPhoto | null>(null);

  const photoMenuItems = useMemo((): MenuItem[] => {
    if (!ctxTarget) return [];
    const sp = ctxTarget;
    const isSel = selectedPaths.has(sp.path);
    return [
      { label: isSel && selectedPaths.size > 1 ? t("menu.importCount", { n: selectedPaths.size }) : t("menu.importSelected"), action: () => startImport(isSel ? [...selectedPaths] : [sp.path]) },
      { label: t("menu.rating"), children: [
        { label: "★★★★★", action: () => setRating(sp.path, 5) },
        { label: "★★★★", action: () => setRating(sp.path, 4) },
        { label: "★★★", action: () => setRating(sp.path, 3) },
        { label: "★★", action: () => setRating(sp.path, 2) },
        { label: "★", action: () => setRating(sp.path, 1) },
        { label: t("menu.clearRating"), action: () => setRating(sp.path, 0) },
      ]},
      { label: t("menu.viewExif"), action: () => { setSelectedPhoto(sp); loadExif(sp); } },
      { label: t("finder.quickLook"), action: () => { setSelectedPhoto(sp); setQuickLook(true); } },
      { label: t("finder.rename"), action: () => setRenamingPath(sp.path) },
      { label: t("finder.copy"), action: () => {
        const paths = isSel && selectedPaths.size > 1 ? [...selectedPaths] : [sp.path];
        setClipboardPaths(paths); showToast(t("finder.copied", { n: paths.length }), 2000, "success");
      } },
      ...(clipboardPaths.length ? [{ label: t("finder.paste"), action: () => void doCopyPaste() }] : []),
      { label: t("finder.moveTo"), action: async () => {
        const dir = await openDialog({ directory: true, title: t("finder.moveTo") });
        if (dir) setPendingMove({ paths: isSel && selectedPaths.size > 1 ? [...selectedPaths] : [sp.path], dest: dir as string });
      } },
      ...(lastMove ? [{ label: t("finder.undoMove"), action: () => void undoLastMove() }] : []),
      { label: t("menu.openLocation"), action: () => { const dir = sp.path.replace(/\\[^\\]+$/, ""); invoke("open_folder", { path: dir }); } },
      SEPARATOR,
      { label: t("menu.selectAll"), action: selectAll },
      { label: t("menu.deselect"), action: clearSelection },
    ];
  }, [ctxTarget, selectedPaths, startImport, setRating, loadExif, selectAll, clearSelection, t]);

  const emptyMenuItems = useMemo((): MenuItem[] => [
    { label: t("menu.refresh"), action: () => selectedDrive && browseDrive(selectedDrive!) },
    { label: t("menu.importAll"), action: () => startImport(photos.map((p) => p.path)) },
    { label: t("menu.selectAll"), action: selectAll },
    { label: t("menu.ai"), action: () => runAnalysis(photos.map((p) => p.path)) },
  ], [photos, selectedDrive, startImport, selectAll, browseDrive, runAnalysis, t]);

  // 照片网格 — 稳定回调(配合 PhotoGridItem memo, 避免整表重渲染)
  // sortedPhotos 用 ref 持有: 评分/分析任一变化都会换数组引用,
  // openViewer 若依赖它, 所有 PhotoGridItem 的 memo 一起失效全量重渲染,
  // 网格动效的帧率先被这个吃掉。ref 读到的永远是最新列表。
  const sortedPhotosRef = useRef(sortedPhotos);
  sortedPhotosRef.current = sortedPhotos;
  const openViewer = useCallback((photo: ScannedPhoto, rect: { x: number; y: number; w: number; h: number; aspect?: number }) => {
    if (photo.isVideo) return; // 视频暂不支持预览
    const index = sortedPhotosRef.current.indexOf(photo);
    logInfo(`查看器打开: index=${index} total=${sortedPhotosRef.current.length} raw=${photo.isRaw}`);
    setViewerOrigin(rect);
    setViewerIndex(index);
  }, []);

  const selectPhoto = useCallback((photo: ScannedPhoto) => {
    setSelectedPhoto(photo);
    loadExif(photo);
  }, [loadExif]);

  // 网格键盘落点: focusPath 失效(筛选/换文件夹)时回落到第一张, Tab 始终能进网格
  const effectiveFocusPath = useMemo(() => {
    if (focusPath && sortedPhotos.some((p) => p.path === focusPath)) return focusPath;
    return sortedPhotos[0]?.path ?? null;
  }, [focusPath, sortedPhotos]);

  // 焦点进入某张卡片时把它设为当前照片(右侧 EXIF / J、X 快捷键都跟着它走)
  const handleCardFocus = useCallback((photo: ScannedPhoto) => {
    setFocusPath(photo.path);
    selectPhoto(photo);
  }, [selectPhoto]);

  // 网格键盘: ←/→ 前后一张, ↑/↓ 按视觉行移动, Home/End 首尾,
  // Space 勾选, Enter 打开查看器。查看器打开时不抢它的方向键。
  const handleGridKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (viewerIndex !== null) return;
    const card = (e.target as HTMLElement).closest<HTMLElement>("[data-photo-path]");
    if (!card) return;
    const path = card.dataset.photoPath;
    if (!path) return;

    if (e.key === " ") {
      // 访达: 空格 = Quick Look 快速预览(勾选用卡片勾选框)
      e.preventDefault();
      const photo = sortedPhotos.find((p) => p.path === path);
      if (photo && !photo.isVideo) { selectPhoto(photo); setQuickLook(true); }
      return;
    }
    if (e.key === "Enter") {
      // 访达: 回车 = 重命名; 打开查看器用双击 / Ctrl+O
      e.preventDefault();
      setRenamingPath(path);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;

    const cards = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[data-photo-path]"));
    const index = cards.indexOf(card);
    if (index < 0) return;

    let next: HTMLElement | undefined;
    if (e.key === "ArrowLeft") next = cards[Math.max(0, index - 1)];
    else if (e.key === "ArrowRight") next = cards[Math.min(cards.length - 1, index + 1)];
    else if (e.key === "Home") next = cards[0];
    else if (e.key === "End") next = cards[cards.length - 1];
    else {
      // 上下按视觉行移动: 找上一/下一行里水平距离最近的那张, 不是简单 ±1
      const cur = card.getBoundingClientRect();
      const down = e.key === "ArrowDown";
      let best: HTMLElement | undefined;
      let bestDx = Infinity;
      for (const candidate of cards) {
        if (candidate === card) continue;
        const r = candidate.getBoundingClientRect();
        const rowDelta = down ? r.top - cur.top : cur.top - r.top;
        if (rowDelta < cur.height * 0.5) continue;
        const dx = Math.abs(r.left - cur.left);
        if (dx < bestDx) { bestDx = dx; best = candidate; }
      }
      next = best;
    }
    if (!next) return;
    e.preventDefault();
    next.focus();
  }, [viewerIndex, sortedPhotos, selectPhoto]);

  const ctxPhoto = useCallback((photo: ScannedPhoto) => setCtxTarget(photo), []);

  const toggleSelect = useCallback(
    (path: string) => handlePhotoClick(path, { ctrlKey: false, shiftKey: false }),
    [handlePhotoClick]
  );

  // ── 访达式操作 ──────────────────────────────────────────────
  const finderGroups = useMemo(() => groupPhotos(sortedPhotos, groupBy).map((g) => ({
    ...g,
    label: g.label === "today" ? t("finder.groupToday")
      : g.label === "yesterday" ? t("finder.groupYesterday")
      : g.label === "thisWeek" ? t("finder.groupWeek")
      : g.label === "thisMonth" ? t("finder.groupMonth")
      : g.label === "earlier" ? t("finder.groupEarlier")
      : g.label,
  })), [sortedPhotos, groupBy, t]);

  const finderActivate = useCallback((photo: ScannedPhoto, mods: { ctrlKey: boolean; shiftKey: boolean }) => {
    const ordered = sortedPhotosRef.current.map((x) => x.path);
    const { next, anchor } = selectionForClick(
      selectedPaths, ordered, photo.path,
      { ctrl: mods.ctrlKey, shift: mods.shiftKey }, finderAnchorRef.current,
    );
    finderAnchorRef.current = anchor;
    applyFinderSelection(next, anchor);
    selectPhoto(photo);
    setFocusPath(photo.path);
  }, [selectedPaths, applyFinderSelection, selectPhoto]);

  const finderClickPath = useCallback((path: string, mods: { ctrlKey: boolean; shiftKey: boolean }) => {
    const photo = sortedPhotosRef.current.find((x) => x.path === path);
    if (photo) finderActivate(photo, mods);
  }, [finderActivate]);

  const refreshCurrentFolder = useCallback(() => {
    if (activeFolder) void loadFolder(activeFolder);
  }, [activeFolder, loadFolder]);

  type FileOpResult = { src: string; dest: string | null; ok: boolean; error: string | null };
  const reportFileOps = useCallback((results: FileOpResult[], okKey: string) => {
    const ok = results.filter((r) => r.ok);
    const bad = results.filter((r) => !r.ok);
    if (ok.length) showToast(t(okKey, { n: ok.length }), 2500, "success");
    if (bad.length) showToast(t("finder.opFailed", { n: bad.length, reason: bad[0].error ?? "" }), 4500, "error");
    return ok;
  }, [t]);

  const doMove = useCallback(async (paths: string[], dest: string) => {
    try {
      const results = await invoke<FileOpResult[]>("move_files", { paths, destDir: dest });
      const ok = reportFileOps(results, "finder.moved");
      if (ok.length) setLastMove({ pairs: ok.map((r) => ({ src: r.src, dest: r.dest! })) });
      refreshCurrentFolder();
    } catch (e) { showToast(String(e), 4500, "error"); }
  }, [reportFileOps, refreshCurrentFolder]);

  const doCopyPaste = useCallback(async () => {
    if (!clipboardPaths.length || !activeFolder) return;
    try {
      const results = await invoke<FileOpResult[]>("copy_files", { paths: clipboardPaths, destDir: activeFolder });
      reportFileOps(results, "finder.pasted");
      refreshCurrentFolder();
    } catch (e) { showToast(String(e), 4500, "error"); }
  }, [clipboardPaths, activeFolder, reportFileOps, refreshCurrentFolder]);

  const undoLastMove = useCallback(async () => {
    if (!lastMove) return;
    // 撤销移动 = 把文件移回原目录(仍不覆盖); 逐个按原父目录分组
    const byDir = new Map<string, string[]>();
    for (const pair of lastMove.pairs) {
      const dir = parentPath(pair.src);
      if (!dir) continue;
      byDir.set(dir, [...(byDir.get(dir) ?? []), pair.dest]);
    }
    for (const [dir, paths] of byDir) {
      const results = await invoke<FileOpResult[]>("move_files", { paths, destDir: dir }).catch(() => []);
      reportFileOps(results, "finder.moved");
    }
    setLastMove(null);
    refreshCurrentFolder();
  }, [lastMove, reportFileOps, refreshCurrentFolder]);

  const renameCommit = useCallback(async (photo: ScannedPhoto, newName: string) => {
    setRenamingPath(null);
    if (!newName || newName === photo.fileName) return;
    const v = validateNewName(newName, photo.fileName);
    if (!v.ok) { showToast(t("finder.renameInvalid"), 3500, "error"); return; }
    try {
      await invoke<string>("rename_file", { path: photo.path, newName });
      refreshCurrentFolder();
    } catch (e) { showToast(String(e), 4500, "error"); }
  }, [refreshCurrentFolder, t]);

  const finderHandlers: FinderHandlers = useMemo(() => ({
    onActivate: finderActivate,
    onOpen: (photo) => openViewer(photo, { x: 0, y: 0, w: 0, h: 0 }),
    onFocus: (photo) => { setFocusPath(photo.path); selectPhoto(photo); },
    onCtx: (photo) => setCtxTarget(photo),
    onDropFiles: (paths, dest) => setPendingMove({ paths, dest }),
    onRenameCommit: renameCommit,
    onRenameCancel: () => setRenamingPath(null),
  }), [finderActivate, openViewer, selectPhoto, renameCommit]);

  // 访达快捷键: 空格 Quick Look / Ctrl+1-4 视图 / Ctrl+A 全选可见 / Ctrl+C/V 复制粘贴
  // Ctrl+↑ 上级 / Ctrl+↓或Ctrl+O 打开 / F2 重命名 / 敲文件名首字母跳转
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (viewerIndex !== null) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const mod = e.ctrlKey || e.metaKey;
      const ordered = sortedPhotosRef.current;
      const focusIdx = ordered.findIndex((x) => x.path === (selectedPhoto?.path ?? effectiveFocusPath));
      const focusPhoto = focusIdx >= 0 ? ordered[focusIdx] : undefined;
      if (quickLook) {
        if (e.key === " " || e.key === "Escape") { e.preventDefault(); setQuickLook(false); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const next = ordered[Math.min(ordered.length - 1, Math.max(0, focusIdx + (e.key === "ArrowRight" ? 1 : -1)))];
          if (next) { selectPhoto(next); setFocusPath(next.path); }
          return;
        }
        return;
      }
      if (mod && ["1", "2", "3", "4"].includes(e.key)) {
        const mode = viewModeFromKey(e.key);
        if (mode) { e.preventDefault(); setViewMode(mode); }
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        applyFinderSelection(new Set(ordered.map((x) => x.path)), focusPhoto?.path ?? null);
        return;
      }
      if (mod && e.key.toLowerCase() === "c") {
        const paths = selectedPaths.size ? [...selectedPaths] : focusPhoto ? [focusPhoto.path] : [];
        if (paths.length) { setClipboardPaths(paths); showToast(t("finder.copied", { n: paths.length }), 2000, "success"); }
        return;
      }
      if (mod && e.key.toLowerCase() === "v") { e.preventDefault(); void doCopyPaste(); return; }
      if (mod && e.key === "ArrowUp") {
        const parent = activeFolder ? parentPath(activeFolder) : null;
        if (parent) { e.preventDefault(); void loadFolder(parent); }
        return;
      }
      if ((mod && e.key === "ArrowDown") || (mod && e.key.toLowerCase() === "o")) {
        if (focusPhoto && !focusPhoto.isVideo) { e.preventDefault(); openViewer(focusPhoto, { x: 0, y: 0, w: 0, h: 0 }); }
        return;
      }
      if (e.key === "F2" && focusPhoto) { e.preventDefault(); setRenamingPath(focusPhoto.path); return; }
      if (e.key === " " && focusPhoto && !focusPhoto.isVideo) {
        // 焦点不在卡片上时空格也预览(卡片上由 handleGridKeyDown 处理, 这里兜底)
        const onCard = (e.target as HTMLElement)?.closest?.("[data-photo-path]");
        if (!onCard) { e.preventDefault(); setQuickLook(true); }
        return;
      }
      // 首字母跳转: 避开评分键 J/X/1-5 与组合键
      if (!mod && !e.altKey && e.key.length === 1 && /[a-zA-Z]/.test(e.key) && !["j", "x"].includes(e.key.toLowerCase())) {
        const now = Date.now();
        const buf = now - typeBufferRef.current.at < 900 ? typeBufferRef.current.text + e.key : e.key;
        typeBufferRef.current = { text: buf, at: now };
        const names = new Map(ordered.map((x) => [x.path, x.fileName]));
        const hit = typeSelect(ordered.map((x) => x.path), names, buf, buf.length > 1 ? focusIdx - 1 : focusIdx);
        const photo = ordered.find((x) => x.path === hit);
        if (photo) {
          selectPhoto(photo); setFocusPath(photo.path);
          finderAnchorRef.current = photo.path;
          applyFinderSelection(new Set([photo.path]), photo.path);
          document.querySelector<HTMLElement>(`[data-photo-path="${CSS.escape(photo.path)}"]`)?.scrollIntoView({ block: "nearest" });
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [viewerIndex, quickLook, selectedPhoto, effectiveFocusPath, selectedPaths, activeFolder, loadFolder, openViewer, selectPhoto, applyFinderSelection, doCopyPaste, setViewMode, t]);

  // 拖拽框选(访达橡皮筋): 空白处按下拖动, 框住的卡片进选择集, Ctrl 并入
  const marqueeRef = useRef<{ startX: number; startY: number; base: Set<string>; additive: boolean } | null>(null);
  const onMarqueeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || viewMode !== "grid") return;
    if ((e.target as HTMLElement).closest("[data-photo-path],button,input,select,a")) return;
    const host = gridScrollRef.current;
    if (!host) return;
    const r = host.getBoundingClientRect();
    marqueeRef.current = {
      startX: e.clientX - r.left + host.scrollLeft,
      startY: e.clientY - r.top + host.scrollTop,
      base: new Set(selectedPaths),
      additive: e.ctrlKey || e.metaKey,
    };
  };
  const onMarqueeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = marqueeRef.current;
    const host = gridScrollRef.current;
    if (!m || !host) return;
    const r = host.getBoundingClientRect();
    const x = e.clientX - r.left + host.scrollLeft;
    const y = e.clientY - r.top + host.scrollTop;
    const rect = {
      x: Math.min(m.startX, x), y: Math.min(m.startY, y),
      w: Math.abs(x - m.startX), h: Math.abs(y - m.startY),
    };
    if (rect.w < 4 && rect.h < 4) return;
    setMarquee(rect);
    const hit = new Set<string>();
    host.querySelectorAll<HTMLElement>("[data-photo-path]").forEach((el) => {
      const er = el.getBoundingClientRect();
      const ex = er.left - r.left + host.scrollLeft;
      const ey = er.top - r.top + host.scrollTop;
      if (ex < rect.x + rect.w && ex + er.width > rect.x && ey < rect.y + rect.h && ey + er.height > rect.y) {
        if (el.dataset.photoPath) hit.add(el.dataset.photoPath);
      }
    });
    const ordered = sortedPhotosRef.current.map((x2) => x2.path);
    applyFinderSelection(marqueeSelect(ordered, hit, m.base, m.additive), null);
  };
  const onMarqueeUp = () => { marqueeRef.current = null; setMarquee(null); };

  // 透明毛玻璃背景: 默认值由系统能力决定(Win11 开 / Win10 关 / 非 Windows 或探测失败保持开),
  // 但**用户存过就永远听用户的**。判据见 os-capability.ts 的 osDefaultGlass。
  const [transparentBg, setTransparentBg] = useState<boolean>(() =>
    osDefaultGlass(osCapabilities, localStorage.getItem("imagefilter-glass")),
  );

  // 置灰只对「确认是 Windows 且确认读到了构建号且不支持」生效。
  // 不能只看 platform —— 否则一次注册表读取失败就会把 Win11 用户的开关置灰。
  const micaUnsupported = isMicaUnsupported(osCapabilities);

  // ── macOS 的窗口外观必须单独处理 ────────────────────────────────────────────
  // Windows 11 的 DWM 会给无边框窗口**自动**加圆角, 所以这套自绘窗口在 Windows 上
  // 看起来是有圆角的; macOS 不会给无边框(且透明)窗口任何圆角, 于是四角是方的。
  // 因此: 确认是 macOS 时, 由外壳自己把窗口裁成圆角(窗口本身透明, 见 tauri.conf.json
  // 的 macOSPrivateApi —— 没有它 macOS 上 transparent 不生效, 圆角裁了也看不见)。
  // 探测失败("unknown")一律走 Windows 路径, 不改动未知平台的行为。
  const isMac = osCapabilities.platform === "macos";

  useEffect(() => {
    localStorage.setItem("imagefilter-glass", transparentBg ? "1" : "0");
  }, [transparentBg]);

  // 浮窗后面整块背景毛玻璃的透明度: 默认 0% 完全透明
  const [backgroundOpacity, setBackgroundOpacity] = useState<number>(() => {
    const raw = localStorage.getItem("imagefilter-background-opacity");
    if (raw !== null) {
      const v = Number(raw);
      return Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0;
    }
    // macOS 默认 70(用户要求): 那边窗口是透明的, 纯透明会显得空。Windows 保持 0。
    // 注意 Number(null) === 0 且是有限数 —— "没存过"必须先用 raw !== null 判掉,
    // 否则这个按平台分支的默认值永远走不到。
    return osCapabilities.platform === "macos" ? 70 : 0;
  });

  // "扫描目录结构..." 只在真的等了一会儿之后才出现。
  //
  // 为什么要这个: 实测(桩模拟 browse_directory 的往返延迟)这行字的可见帧数 ——
  //   0ms 档 1 帧、32ms 档 2 帧  → 那不是"提示", 是闪一下
  //   250ms 档 42 帧(233ms)、600ms 档 105 帧(585ms) → 那时它是必要的反馈
  // 所以是**延迟出现**, 不是删掉: 等 SCAN_HINT_DELAY_MS 还没回来才显示。
  // 不删的理由: 真实存储卡上 browse.rs 的 has_subdirectories 要对每个子目录各探一次,
  // 等几秒是可能的 —— 那种时候面板不能一片空白什么反馈都没有。
  const [showScanning, setShowScanning] = useState(false);
  useEffect(() => {
    if (!browsing) { setShowScanning(false); return; }
    const timer = window.setTimeout(() => setShowScanning(true), SCAN_HINT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [browsing]);

  useEffect(() => {
    document.documentElement.style.setProperty("--background-opacity", `${backgroundOpacity}%`);
    localStorage.setItem("imagefilter-background-opacity", String(backgroundOpacity));
  }, [backgroundOpacity]);

  // 导入栏/工具栏默认收起: 照片或选中数从空变非空时自动展开, 清空后自动收起
  const [toolbarOpen, setToolbarOpen] = useState(false);
  const [importBarOpen, setImportBarOpen] = useState(false);
  const hadPhotosRef = useRef(false);
  const hadSelectionRef = useRef(false);
  const selectedCount = selectedPaths.size;

  useEffect(() => {
    const hasPhotos = photos.length > 0;
    const hasSelection = selectedCount > 0;
    if ((hasPhotos && !hadPhotosRef.current) || (hasSelection && !hadSelectionRef.current)) {
      setToolbarOpen(true);
      setImportBarOpen(true);
    }
    if (!hasPhotos) {
      setToolbarOpen(false);
      setImportBarOpen(false);
    }
    hadPhotosRef.current = hasPhotos;
    hadSelectionRef.current = hasSelection;
  }, [photos.length, selectedCount]);

  // 可见区域全图预加载
  const [visiblePaths, setVisiblePaths] = useState<Set<string>>(new Set());
  const preloadVersionRef = useRef(0);

  useEffect(() => {
    setVisiblePaths(new Set());
    const observer = new IntersectionObserver((entries) => {
      setVisiblePaths((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const entry of entries) {
          const path = (entry.target as HTMLElement).dataset.photoPath;
          if (!path) continue;
          if (entry.isIntersecting) {
            if (!next.has(path)) { next.add(path); changed = true; }
          } else if (next.delete(path)) {
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, { rootMargin: "250px", threshold: 0.01 });
    document.querySelectorAll<HTMLElement>("[data-photo-path]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [sortedPhotos]);

  useEffect(() => {
    const version = ++preloadVersionRef.current;
    if (!preloadFull || viewerIndex !== null) return;
    const visiblePhotoPaths = [...visiblePaths].filter((path) =>
      photos.some((p) => p.path === path && !p.isVideo)
    );
    if (visiblePhotoPaths.length === 0) return;

    const timer = window.setTimeout(() => {
      const queue = [...visiblePhotoPaths];
      let cancelled = false;
      const next = () => {
        if (cancelled || version !== preloadVersionRef.current) return;
        const path = queue.shift();
        if (!path) return;
        invoke<string>("get_full_image", { filePath: path })
          .then((diskPath) => new Promise<void>((resolve, reject) => {
            const img = new Image();
            img.decoding = "async";
            const ready = () => {
              if (typeof img.decode === "function") {
                img.decode().then(() => resolve()).catch(() => reject(new Error("decode failed")));
              } else {
                resolve();
              }
            };
            img.onload = ready;
            img.onerror = () => reject(new Error("load failed"));
            img.src = convertFileSrc(diskPath);
          }))
          .catch(() => {})
          .finally(() => next());
      };
      next();
      return () => { cancelled = true; };
    }, 300);

    return () => window.clearTimeout(timer);
  }, [preloadFull, viewerIndex, visiblePaths, photos]);

  // ── 网格物理动效: 选中框 morph + 筛选/排序 FLIP ──────────────────
  // 覆盖层是单个 DOM, 四边独立弹簧(前导 stiff/后随 gentle)在格子间
  // 流动拉伸; 它在滚动内容内部, 滚动时天然贴合不滞后。
  // FLIP 只动视口内可见卡片且封顶 flipMaxCards: 屏外写 transform 会
  // 击穿 content-visibility 的跳过渲染。消失的卡片直接移除不做离场
  // (ghost 会留布局洞); 新出现的 materialize。列数变化不做 FLIP
  // (滑杆拖动是连续变化, 逐格 FLIP 只会跟手打架), 选中框靠
  // ResizeObserver 瞬时跟随。
  const gridRef = useRef<HTMLDivElement | null>(null);
  const gridScrollRef = useRef<HTMLDivElement | null>(null);
  const selectionOverlayRef = useRef<HTMLDivElement | null>(null);
  const prevOrderRef = useRef<string[] | null>(null);
  const prevRectsRef = useRef(new Map<string, Rect>());
  const flipHandleRef = useRef<SpringHandle | null>(null);
  const materializeHandleRef = useRef<SpringHandle | null>(null);
  const animatedCardsRef = useRef(new Set<HTMLElement>());
  const overlayHandleRef = useRef<SpringHandle | null>(null);
  const overlayPresentRef = useRef<Rect | null>(null);
  const overlayTargetRef = useRef<Rect | null>(null);
  const overlayPathRef = useRef<string | null>(null);
  const selectedPath = selectedPhoto?.path ?? null;

  const writeOverlay = useCallback((r: Rect) => {
    const el = selectionOverlayRef.current;
    if (!el) return;
    overlayPresentRef.current = r;
    // 向外扩 2px: 旧 ring-2 是画在卡片外侧的 box-shadow, border 默认
    // 画在盒内会吃掉照片边缘 2px
    el.style.transform = `translate(${r.x - 2}px, ${r.y - 2}px)`;
    el.style.width = `${Math.max(0, r.w + 4)}px`;
    el.style.height = `${Math.max(0, r.h + 4)}px`;
  }, []);

  const clearCardAnimations = useCallback(() => {
    flipHandleRef.current?.stop();
    materializeHandleRef.current?.stop();
    flipHandleRef.current = null;
    materializeHandleRef.current = null;
    animatedCardsRef.current.forEach((el) => {
      el.style.transform = "";
      el.style.opacity = "";
      el.style.zIndex = "";
    });
    animatedCardsRef.current.clear();
  }, []);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    const scroll = gridScrollRef.current;
    const order = sortedPhotos.map((p) => p.path);
    const prevOrder = prevOrderRef.current;
    const orderChanged = !!prevOrder && (
      prevOrder.length !== order.length || prevOrder.some((p, i) => p !== order[i])
    );

    const els = new Map<string, HTMLElement>();
    grid?.querySelectorAll<HTMLElement>("[data-photo-path]").forEach((el) => {
      if (el.dataset.photoPath) els.set(el.dataset.photoPath, el);
    });
    const layoutRect = (el: HTMLElement): Rect => ({
      x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight,
    });

    if (orderChanged && grid && scroll) {
      // 连切筛选打断上一轮: 先清掉旧 transform 再量新布局, 防写旧 DOM
      clearCardAnimations();
      const prevSet = new Set(prevOrder);
      const overlap = order.filter((p) => prevRectsRef.current.has(p)).length;
      const sameFolder = order.length > 0 && prevOrder.length > 0
        && overlap / Math.min(order.length, prevOrder.length) > 0.5;
      if (sameFolder && !prefersReducedMotion()) {
        const sr = scroll.getBoundingClientRect();
        const flipItems: { el: HTMLElement; dx: number; dy: number }[] = [];
        const matItems: HTMLElement[] = [];
        // 批量读: 只读视口内(visiblePaths 预筛 + rect 复核), 封顶
        for (const path of order) {
          if (flipItems.length + matItems.length >= MOTION_TUNING.flipMaxCards) break;
          if (!visiblePaths.has(path)) continue;
          const el = els.get(path);
          if (!el) continue;
          const vr = el.getBoundingClientRect();
          if (vr.bottom < sr.top || vr.top > sr.bottom || vr.right < sr.left || vr.left > sr.right) continue;
          const prev = prevRectsRef.current.get(path);
          if (prev) {
            const d = flipDelta(prev, layoutRect(el));
            if (Math.abs(d.x) > 1 || Math.abs(d.y) > 1) flipItems.push({ el, dx: d.x, dy: d.y });
          } else if (!prevSet.has(path)) {
            matItems.push(el);
          }
          // 之前存在但没捕获到 rect(当时在屏外): 原地出现, 不假装 materialize
        }
        // 批量写 invert, 再弹簧回位
        if (flipItems.length > 0) {
          flipItems.forEach(({ el, dx, dy }) => {
            el.style.transform = `translate(${dx}px, ${dy}px)`;
            el.style.zIndex = "5";
            animatedCardsRef.current.add(el);
          });
          const from = flipItems.flatMap(({ dx, dy }) => [dx, dy]);
          flipHandleRef.current = animateSpring({
            from,
            to: from.map(() => 0),
            config: "gentle",
            restEps: 0.05,
            onUpdate: (values) => {
              flipItems.forEach(({ el }, i) => {
                el.style.transform = `translate(${values[i * 2]}px, ${values[i * 2 + 1]}px)`;
              });
            },
            onRest: () => {
              flipItems.forEach(({ el }) => {
                el.style.transform = "";
                el.style.zIndex = "";
                animatedCardsRef.current.delete(el);
              });
            },
          });
        }
        if (matItems.length > 0) {
          matItems.forEach((el) => {
            el.style.opacity = "0";
            el.style.transform = "scale(0.92)";
            animatedCardsRef.current.add(el);
          });
          materializeHandleRef.current = animateSpring({
            from: matItems.flatMap(() => [0.92, 0]),
            to: matItems.flatMap(() => [1, 1]),
            config: "snappy",
            restEps: 0.001,
            decorative: true,
            onUpdate: (values) => {
              matItems.forEach((el, i) => {
                el.style.transform = `scale(${values[i * 2]})`;
                el.style.opacity = String(Math.min(1, Math.max(0, values[i * 2 + 1])));
              });
            },
            onRest: () => {
              matItems.forEach((el) => {
                el.style.transform = "";
                el.style.opacity = "";
                animatedCardsRef.current.delete(el);
              });
            },
          });
        }
      }
    }

    // 捕获当前可见卡片 rect 供下一次 FLIP(内容坐标, 与 scrollTop 无关,
    // 筛选时滚动位置跳动不污染位移计算)
    if (prevRectsRef.current.size > order.length + 256) prevRectsRef.current.clear();
    visiblePaths.forEach((path) => {
      const el = els.get(path);
      if (el) prevRectsRef.current.set(path, layoutRect(el));
    });
    prevOrderRef.current = order;

    // ── 选中框覆盖层 ──
    const overlay = selectionOverlayRef.current;
    const selectedEl = selectedPath ? els.get(selectedPath) : undefined;
    if (!overlay || !selectedEl || !selectedPath) {
      // 选中不在当前筛选列表: 隐藏, 不留一个框在旧位置
      overlayHandleRef.current?.stop();
      overlayPresentRef.current = null;
      overlayTargetRef.current = null;
      overlayPathRef.current = null;
      if (overlay) overlay.style.opacity = "0";
      return;
    }
    prevRectsRef.current.set(selectedPath, layoutRect(selectedEl));
    const rect = layoutRect(selectedEl);
    const prevTarget = overlayTargetRef.current;
    const pathChanged = overlayPathRef.current !== selectedPath;
    overlayTargetRef.current = rect;
    overlayPathRef.current = selectedPath;
    overlay.style.opacity = "1";
    const present = overlayPresentRef.current;
    const moved = rectChanged(prevTarget, rect);
    if (!present || (pathChanged && shouldSnapMorph(present, rect, window.innerHeight))) {
      overlayHandleRef.current?.stop();
      writeOverlay(rect);
      return;
    }
    if (!pathChanged && !moved) return;
    // 同一张卡但几何变了(列数/面板/窗口): 瞬时贴合, 不弹簧追赶 ——
    // 追赶期间框会横跨邻卡(实机截图), 布局变化不是选图 morph
    if (!pathChanged && moved) {
      overlayHandleRef.current?.stop();
      writeOverlay(rect);
      return;
    }
    const prev = overlayHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0, 0, 0, 0];
    prev?.stop();
    overlayHandleRef.current = animateSpring({
      from: [present.x, present.y, present.x + present.w, present.y + present.h],
      to: [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h],
      config: edgeSpringConfigs(present, rect),
      velocity,
      restEps: 0.05,
      onUpdate: ([l, t, r, b]) => writeOverlay({ x: l, y: t, w: r - l, h: b - t }),
      onRest: () => writeOverlay(rect),
    });
  }, [sortedPhotos, visiblePaths, selectedPath, clearCardAnimations, writeOverlay]);

  const visiblePathsRef = useRef(visiblePaths);
  visiblePathsRef.current = visiblePaths;

  // 网格宽度/卡片尺寸变化(面板展开、列数滑杆、窗口缩放): 选中框瞬时
  // 贴合不滞后, FLIP 取消(布局基准已变), rect 重新捕获。
  // 只看宽度: 筛选时网格高度变化不该误杀刚启动的 FLIP。
  // ⚠️ 网格是条件挂载(空状态/加载中不渲染): 本 effect 必须随
  // gridMounted 重跑, 否则首屏空状态时 gridRef 为 null 直接 return,
  // 之后网格挂上也永远没注册 ResizeObserver —— 列数缩放时选中框
  // 停在旧几何横跨邻卡(实机截图根因)。
  const gridMounted = photos.length > 0 && !browsing && !loadingFolder;
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    let lastW = grid.clientWidth;
    let lastCardW = 0;
    const snapToSelected = () => {
      clearCardAnimations();
      const overlay = selectionOverlayRef.current;
      const path = overlayPathRef.current;
      const el = path
        ? Array.from(grid.querySelectorAll<HTMLElement>("[data-photo-path]"))
            .find((c) => c.dataset.photoPath === path)
        : undefined;
      if (overlay && el) {
        overlayHandleRef.current?.stop();
        const rect = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
        overlayTargetRef.current = rect;
        writeOverlay(rect);
      }
      prevRectsRef.current.clear();
      grid.querySelectorAll<HTMLElement>("[data-photo-path]").forEach((c) => {
        const p = c.dataset.photoPath;
        if (p && visiblePathsRef.current.has(p)) {
          prevRectsRef.current.set(p, {
            x: c.offsetLeft, y: c.offsetTop, w: c.offsetWidth, h: c.offsetHeight,
          });
        }
      });
    };
    const ro = new ResizeObserver(() => {
      const w = grid.clientWidth;
      const card = grid.querySelector<HTMLElement>("[data-photo-path]");
      const cardW = card?.offsetWidth ?? 0;
      const widthChanged = Math.abs(w - lastW) > 1;
      const cardChanged = lastCardW > 0 && Math.abs(cardW - lastCardW) > 1;
      lastW = w;
      if (cardW) lastCardW = cardW;
      if (!widthChanged && !cardChanged) return;
      snapToSelected();
    });
    ro.observe(grid);
    // 兜底两路: 列数滑杆改的是注入样式表(网格宽不变、卡宽变),
    // 窗口 resize 同理 —— 任一路漏报, 另一路补上, 框不许停旧几何
    const onWindowResize = () => requestAnimationFrame(snapToSelected);
    window.addEventListener("resize", onWindowResize);
    const colsStyle = document.getElementById("imagefilter-grid-cols");
    const mo = colsStyle
      ? new MutationObserver(() => requestAnimationFrame(snapToSelected))
      : null;
    if (colsStyle && mo) mo.observe(colsStyle, { childList: true, characterData: true, subtree: true });
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onWindowResize);
      mo?.disconnect();
    };
  }, [clearCardAnimations, writeOverlay, gridMounted]);

  const previewSrc = selectedPhoto
    ? (thumbnails[selectedPhoto.path] && thumbnails[selectedPhoto.path] !== "__err__"
        ? thumbnails[selectedPhoto.path]
        : convertFileSrc(selectedPhoto.path))
    : null;

  const activeNode = activeFolder ? findFolderNode(folderTree, activeFolder) : null;
  // 只有"数量显示开着 + 选了叶子文件夹 + 真的有照片"才显示张数。
  // 未选目录、选中有子目录的文件夹、数量显示关闭、空目录 —— 一律显示状态。
  // 视频不算进"张"; 它们的数量在目录树的视频角标上单独显示。
  const activePhotoCount = photos.filter((p) => !p.isVideo).length;
  const footerPhotoCount =
    showCounts && activeNode !== null && !activeNode.hasSubdirs && activePhotoCount > 0
      ? activePhotoCount
      : null;

  return (
    <div
      className={`flex flex-col h-screen w-screen overflow-hidden text-zinc-100 transition-colors duration-200 ${isMac ? "rounded-xl" : ""} ${transparentBg ? "" : "bg-zinc-950"}`}
      style={transparentBg ? { backgroundColor: backgroundOpacity > 0 ? "var(--background-bg)" : "transparent" } : undefined}
    >
      <MacPermissionGuide isMac={isMac} />
      {/* Custom title bar */}
      <TitleBar
        platform={osCapabilities.platform}
        preloadFull={preloadFull}
        onTogglePreloadFull={togglePreloadFull}
        autoAdvance={autoAdvance}
        onToggleAutoAdvance={toggleAutoAdvance}
        showCounts={showCounts}
        onToggleShowCounts={() => setShowCounts(!showCounts)}
        gridFit={gridFit}
        onGridFitChange={setGridFit}
        xmpMode={xmpMode}
        onXmpModeChange={setXmpMode}
        xmpStatus={xmpStatus}
        lrcProbe={lrcProbe}
        lrcMode={lrcMode}
        onLrcModeChange={setLrcMode}
        onReprobeLightroom={probeLightroom}
        transparentBg={transparentBg}
        micaUnsupported={micaUnsupported}
        onToggleTransparentBg={() => setTransparentBg((v) => !v)}
        backgroundOpacity={backgroundOpacity}
        onBackgroundOpacityChange={setBackgroundOpacity}
      />
      <div className="flex flex-1 min-h-0">
      {/* === Left Sidebar === */}
      <FloatingPanel side="left" title={t("devices.panel")}>
        {/* 面板级右键菜单 (空白区域/刷新按钮区域) */}
        <PixelMenu items={[
          { label: t("devices.refresh"), action: () => selectedDrive && browseDrive(selectedDrive!) },
          //{ label: "刷新设备列表", action: detectDrives },
        ]}>
        <div className="flex items-center justify-between px-3 pt-2 pb-1">
          <span className="text-[10px] font-semibold tracking-[0.08em] text-zinc-500">
            {t("devices.disks")}
          </span>
          <Tip label={t("devices.refresh")}>
            <button
              onClick={() => selectedDrive && browseDrive(selectedDrive!)}
              disabled={!selectedDrive}
              className="w-5 h-5 flex items-center justify-center rounded text-zinc-600 hover:text-zinc-300 hover:bg-zinc-800 disabled:opacity-30 disabled:pointer-events-none transition-colors"
            >
              <Rotate theme="outline" size={14} strokeWidth={4} />
            </button>
          </Tip>
        </div>
        {/* 设备列表 — 每个设备独立右键菜单, 可移动设备含"弹出设备" */}
        <div className="px-2 pb-1.5 space-y-0.5 max-h-40 overflow-auto no-scrollbar">
            {drives.map((d) => (
            <PixelMenu key={d.mountPoint} items={[
              { label: t("devices.open"), action: () => browseDrive(d.mountPoint) },
              d.driveType === "removable" ? { label: t("devices.eject"), action: () => {
                if (importing) { showToast(t("devices.ejectBusy"), 3000, "error"); return; }
                invoke("eject_drive", { mountPoint: d.mountPoint })
                  .then(() => {
                    showToast(t("devices.ejectOk", { dir: d.mountPoint }), 1500, "success");
                    setTimeout(detectDrives, 800); // 弹出后刷新设备列表
                  })
                  .catch((e) => { console.error("eject failed:", e); showToast(t("devices.ejectFail"), 4000, "error"); });
              } } : { label: t("devices.fixedDisk"), disabled: true },
              { label: t("devices.refreshList"), action: () => selectedDrive && browseDrive(selectedDrive!)  },
            ].filter(Boolean) as MenuItem[]}>
            <button
              onClick={() => browseDrive(d.mountPoint)}
              data-selected={selectedDrive === d.mountPoint}
              className={`press-row relative w-full text-left pl-2 pr-2 py-1.5 rounded-2xl text-[12px] flex items-center gap-1.5 focus-ring ${
                selectedDrive === d.mountPoint
                  ? "bg-emerald-500/10 text-emerald-300"
                  : "hover:bg-zinc-800/60 text-zinc-400"
              }`}
            >
              {selectedDrive === d.mountPoint && (
                <span className="absolute left-0 top-1/2 -translate-y-1/2 h-3.5 w-[2px] rounded-full bg-emerald-400" aria-hidden="true" />
              )}
              {/* 可移动设备=U盘图标, 固定磁盘=磁盘图标 (IconPark) */}
              {d.driveType === "removable"
                ? <DiskOne theme="outline" size={14} strokeWidth={4} className="text-brand flex-shrink-0" />
                : <Disk theme="outline" size={14} strokeWidth={4} className="text-zinc-500 flex-shrink-0" />}
              <span className="truncate">{d.label}</span>
              <span className="ml-auto max-w-[56px] shrink-0 truncate text-[10px] tabular-nums text-zinc-600">{d.mountPoint}</span>
            </button>
            </PixelMenu>
          ))}
          {drives.length === 0 && (
            <p className="text-zinc-600 text-[11px] px-2 py-2">{t("devices.noDevices")}</p>
          )}
        </div>

        <div className="flex-1 overflow-auto px-2 py-1.5 no-scrollbar">
          {/* 整个区域由 browsing 把门：正在扫描时, 除了"等久了才出现"的提示, 什么都不显示。
              为什么必须这么写: 这条链是 扫描中 → 树 → 未扫描/选择设备。如果把"扫描中"改成
              延迟出现却不把门, 那 150ms 里链子就会掉到最后一段 —— 而 browseDrive 已经设上了
              selectedDrive, 于是闪的不再是"扫描目录结构"而是"未扫描"(实测 0ms 档 1 帧)。
              门内留空, 外面就永远看不到中间态。 */}
          {browsing ? (
            showScanning ? (
              <p className="text-[11px] text-brand px-2 animate-pulse">
                {t("devices.scanning")}
              </p>
            ) : null
          ) : folderTree ? (
            <div className="tree-enter">
              <div className="border-t border-divider my-1.5" />
              <button
                onClick={() => loadFolder(folderTree.path)}
                data-selected={activeFolder === folderTree.path}
                className={`press-row relative w-full text-left pl-2 pr-2 py-1.5 rounded-2xl text-[12px] flex items-center gap-2 focus-ring ${
                  activeFolder === folderTree.path
                    ? "bg-emerald-500/10 text-emerald-300"
                    : "text-zinc-400 hover:bg-zinc-800/60"
                }`}
              >
                {activeFolder === folderTree.path && (
                  <span className="absolute left-0 top-1/2 -translate-y-1/2 h-3.5 w-[2px] rounded-full bg-emerald-400" aria-hidden="true" />
                )}
                <FolderClose theme="outline" size={14} strokeWidth={4} className="flex-shrink-0 text-zinc-500" />
                <span className="truncate">{t("devices.root")}</span>
                {showCounts && (
                  <span className="ml-auto flex items-center gap-1.5 flex-shrink-0 whitespace-nowrap">
                    {folderTree.videoCount > 0 && (
                      <span className="flex items-center gap-0.5" title={t("devices.videos", { n: folderTree.videoCount })}>
                        <Movie theme="outline" size={12} strokeWidth={4} className={activeFolder === folderTree.path ? "text-brand-hover/70" : "text-zinc-600"} />
                        <span className={`text-[10px] tabular-nums ${activeFolder === folderTree.path ? "text-brand-hover/70" : "text-zinc-600"}`}>
                          {folderTree.videoCount}
                        </span>
                      </span>
                    )}
                    <span className={`text-[10px] tabular-nums ${activeFolder === folderTree.path ? "text-brand-hover/70" : "text-zinc-600"}`}>
                      {folderTree.hasSubdirs
                        ? t("devices.folders", { n: folderTree.subfolderCount })
                        : t("devices.photos", { n: folderTree.photoCount })}
                    </span>
                  </span>
                )}
              </button>
              {folderTree.children.map((child) => (
                <FolderTreeItem
                  key={child.path}
                  node={child}
                  activeFolder={activeFolder}
                  onSelect={loadFolder}
                  depth={1}
                  showCounts={showCounts}
                  onDropFiles={(paths, dest) => setPendingMove({ paths, dest })}
                />
              ))}
            </div>
          ) : (
            <p className="text-zinc-600 text-[11px] px-2 py-2">
              {selectedDrive ? t("devices.notScanned") : t("devices.selectDevice")}
            </p>
          )}
        </div>

        <div className="px-3 py-2 border-t border-divider flex items-center gap-2 text-[10px] text-zinc-500">
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              browsing || loadingFolder
                ? "bg-amber-400"
                : selectedDrive
                  ? "bg-emerald-500"
                  : "bg-zinc-600"
            }`}
            aria-hidden="true"
          />
          <span className="truncate tabular-nums">
            {browsing
              ? t("devices.browsing")
              : loadingFolder
                ? t("devices.loading")
                : footerPhotoCount !== null
                  ? t("devices.photos", { n: footerPhotoCount })
                  : t("devices.ready")}
          </span>
        </div>
        </PixelMenu>
      </FloatingPanel>

      {/* === Center === */}
      {/* 这两条栏长得像浮窗, 那就让它真的浮起来: 网格铺满整个高度、照片从它们底下滚过去。
          之前它们是正常占位的兄弟节点 —— 实测工具栏吃掉 70px、导入栏吃掉 97px,
          766px 的内容高度里有 167px 是被两条实心带子占掉的。
          内边距由 CollapsibleBar 写的 --top-bar-h / --bottom-bar-h 决定, 所以展开/收起
          时网格的可滚动范围会跟着变, 首行末行始终滚得出来。 */}
      <main className="relative flex-1 min-w-0 bg-grid">
        {/* 顶部工具栏 — 可折叠圆角浮窗 */}
        <div className="absolute left-0 right-0 top-0 z-40">
        <PhotoToolbar
          selectedDrive={selectedDrive}
          photosCount={photos.length}
          selectedCount={selectedPaths.size}
          sortBy={sortBy}
          onSortByChange={(v) => setSortBy(v)}
          sortDir={sortDir}
          onToggleSortDir={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}
          starFilter={starFilter}
          onStarFilterChange={setStarFilter}
          flagFilter={flagFilter}
          onFlagFilterChange={setFlagFilter}
          onClearFilters={clearFilters}
          analyzing={analyzing}
          analyzeCount={selectionScope.length}
          onSelectAll={selectAll}
          onClearSelection={clearSelection}
          onAnalyzeAll={() => runAnalysis(analysisScope)}
          onStopAnalysis={stopAnalysis}
          onExportPicks={() => setExportPicksOpen(true)}
          expanded={toolbarOpen}
          onToggle={() => setToolbarOpen((v) => !v)}
        />
        </div>

        <PixelMenu items={emptyMenuItems}>
        {/* 中心主区域 — 照片网格/空状态/加载中 */}
        <ScrollFadeZone className="absolute inset-0">
<div ref={gridScrollRef} onPointerDown={onMarqueeDown} onPointerMove={onMarqueeMove} onPointerUp={onMarqueeUp} className="relative h-full overflow-auto px-3 pt-[calc(var(--top-bar-h,0px)+0.75rem)] pb-[calc(var(--bottom-bar-h,0px)+0.75rem)] no-scrollbar">
          {marquee && <div aria-hidden="true" className="pointer-events-none absolute z-20 rounded border border-emerald-400/70 bg-emerald-400/10" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
          {browsing || loadingFolder ? (
            <div className="flex items-center justify-center h-full">
              <div className="flex flex-col items-center gap-3">
                <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                <p className="text-zinc-500 text-sm">
                  {browsing ? t("grid.browsing") : t("grid.loading")}
                </p>
              </div>
            </div>
          ) : photos.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              {selectedDrive ? (
                <p className="text-zinc-600 text-sm">
                  {activeFolder ? t("grid.noPhotos") : t("grid.clickFolder")}
                </p>
              ) : (
                <WelcomeGuide />
              )}
            </div>
          ) : (
            // Phase 4(4.4-A): 整块网格只挂**一个** PixelMenu —— 右键卡片显示那张的菜单,
            // 右键空白回落到 emptyMenuItems。每张卡片各挂一个, 就等于"任何一次勾选都让
            // 所有卡片换 props", 双层 memo 全废(见 PhotoGridItem 上方注释)。
            <PixelMenu items={ctxTarget ? photoMenuItems : emptyMenuItems}>
            <div
              onContextMenu={(e) => {
                // 空白处右键: 清掉上一个右键目标, 菜单才会回落到"空白菜单"。
                // 卡片自己的 handler 先跑(只置不清), 这里靠 DOM 判定区分目标,
                // 不依赖两次 setState 的先后 —— 见 docs 4.4-A 的"新鲜度不变式"。
                if (!(e.target as HTMLElement).closest("[data-photo-path]")) setCtxTarget(null);
              }}
            >
              {/* 维度③ 的提示: 只看分析结果、还有没分析过的照片时才出现(docs 4.2) */}
              {showPendingHint && (
                <div className="mb-2 flex items-center gap-2 text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-2xl px-3 py-1.5">
                  <span>{t("grid.pendingAnalysis", { n: pendingAnalysis.length })}</span>
                  <button
                    onClick={() => runAnalysis(pendingAnalysis)}
                    disabled={analyzing}
                    className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 disabled:opacity-50"
                  >{t("grid.analyzePending", { n: pendingAnalysis.length })}</button>
                </div>
              )}
              {/* 三维筛到 0 张的兜底: "未分析"提示盖不住"全分析完但没命中"这一支 */}
              {showNoMatch && (
                <div className="mb-2 flex items-center gap-2 text-[11px] text-zinc-400 bg-zinc-800/40 border border-zinc-700/40 rounded-2xl px-3 py-1.5">
                  <span>{t("grid.noMatch")}</span>
                  <button
                    onClick={clearFilters}
                    className="px-2 py-0.5 rounded bg-zinc-700/60 hover:bg-zinc-700"
                  >{t("toolbar.clearFilters")}</button>
                </div>
              )}
            <FinderBar viewMode={viewMode} onViewMode={setViewMode} groupBy={groupBy} onGroupBy={setGroupBy}
              activeFolder={activeFolder} onJumpFolder={(path) => void loadFolder(path)} />
            {viewMode === "list" ? (
              <div onKeyDown={handleGridKeyDown}>
                <FinderListView groups={finderGroups} thumbnails={thumbnails} selectedPaths={selectedPaths}
                  focusPath={effectiveFocusPath} ratings={ratings} renamingPath={renamingPath}
                  sortBy={sortBy} sortDir={sortDir}
                  onSort={(key) => { if (sortBy === key) setSortDir((d) => d === "asc" ? "desc" : "asc"); else setSortBy(key); }}
                  handlers={finderHandlers} />
              </div>
            ) : viewMode === "columns" ? (
              <div onKeyDown={handleGridKeyDown}>
                <FinderColumnsView folderTree={folderTree} activeFolder={activeFolder} photos={sortedPhotos}
                  thumbnails={thumbnails} selectedPaths={selectedPaths} focusPath={effectiveFocusPath}
                  onJumpFolder={(path) => void loadFolder(path)} handlers={finderHandlers} />
              </div>
            ) : viewMode === "gallery" ? (
              <div onKeyDown={handleGridKeyDown}>
                <FinderGalleryView photos={sortedPhotos} selectedPhoto={selectedPhoto} thumbnails={thumbnails}
                  selectedPaths={selectedPaths} handlers={finderHandlers} />
              </div>
            ) : finderGroups.length > 1 ? (
              finderGroups.map((g) => (
                <div key={g.key} className="mb-3">
                  <div className="px-1 pt-1 pb-1.5 text-[10px] font-semibold tracking-[0.08em] text-zinc-500">{g.label} · {g.items.length}</div>
                  <div className="relative grid photo-grid gap-2 content-start" onKeyDown={handleGridKeyDown}>
                    {g.items.map((photo) => (
                      <PhotoGridItem key={photo.path} photo={photo}
                        thumbnail={thumbnails[photo.path] === "__err__" ? undefined : thumbnails[photo.path]}
                        isSelected={selectedPhoto?.path === photo.path} isChecked={selectedPaths.has(photo.path)}
                        selectionActive={selectionScope.length > 0} isFocused={photo.path === effectiveFocusPath}
                        fit={gridFit} analysis={analysis[photo.path]} rating={ratings[photo.path]}
                        onToggle={finderClickPath} onToggleDirect={toggleSelect} onRate={setRating}
                        onOpenViewer={openViewer} onFocus={handleCardFocus} onCtx={ctxPhoto} loadThumb={loadThumbnail} dragPaths={selectedPaths.has(photo.path) && selectedPaths.size > 1 ? [...selectedPaths] : [photo.path]} />
                    ))}
                  </div>
                </div>
              ))
            ) : (
            <div ref={gridRef} className="relative grid photo-grid gap-2 content-start" onKeyDown={handleGridKeyDown}>
              {sortedPhotos.map((photo) => (
                <PhotoGridItem
                  key={photo.path}
                  photo={photo}
                  thumbnail={
                    thumbnails[photo.path] === "__err__"
                      ? undefined
                      : thumbnails[photo.path]
                  }
                  isSelected={selectedPhoto?.path === photo.path}
                  isChecked={selectedPaths.has(photo.path)}
                  selectionActive={selectionScope.length > 0}
                  isFocused={photo.path === effectiveFocusPath}
                  fit={gridFit}
                  analysis={analysis[photo.path]}
                  rating={ratings[photo.path]}
                  onToggle={finderClickPath}
                  onToggleDirect={toggleSelect}
                  onRate={setRating}
                  onOpenViewer={openViewer}
                  onFocus={handleCardFocus}
                  onCtx={ctxPhoto}
                  loadThumb={loadThumbnail}
                  dragPaths={selectedPaths.has(photo.path) && selectedPaths.size > 1 ? [...selectedPaths] : [photo.path]}
                />
              ))}
              {/* 选中框覆盖层: 单个 DOM 四边弹簧 morph, 卡片自身不画 ring */}
              <div
                ref={selectionOverlayRef}
                data-selection-overlay
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-0 z-10 rounded-lg border-2 border-brand will-change-transform"
                style={{ opacity: 0, width: 0, height: 0 }}
              />
            </div>
            )}
            </div>
            </PixelMenu>
          )}
        </div>
        </ScrollFadeZone>
        </PixelMenu>

        {/* ═══ 底部导入栏 — 可折叠圆角浮窗 ═══ */}
        <div className="absolute left-0 right-0 bottom-0 z-40">
        <ImportBar
          destDir={destDir}
          folderRule={folderRule}
          fileRule={fileRule}
          setFolderRule={setFolderRule}
          setFileRule={setFileRule}
          customFolder={customFolder}
          setCustomFolder={setCustomFolder}
          useCustomFolder={useCustomFolder}
          setUseCustomFolder={setUseCustomFolder}
          importing={importing}
          importProgress={importProgress}
          importDone={importDone}
          importError={importError}
          importResult={importResult}
          history={importHistory}
          scheme={importScheme}
          selectedCount={selectedPaths.size}
          lrcProbe={lrcProbe}
          lrcSending={lrcSending}
          lrcSent={lrcSent}
          lrcPhase={lrcPhase}
          onSendToLightroom={importToLightroom}
          onPickDestDir={pickDestDir}
          onOpenFolder={(dir) => invoke("open_folder", { path: dir })}
          onImport={() => startImport([...selectedPaths])}
          expanded={importBarOpen}
          onToggle={() => setImportBarOpen((v) => !v)}
        />
        </div>
      </main>

      {/* ═══ 右侧面板 — EXIF详细信息浮窗 ═══ */}
      <FloatingPanel side="right" title={t("exif.panel")} defaultOpen={false} autoOpenKey={selectedPhoto?.path}>
        <div className="flex-1 overflow-auto p-3 no-scrollbar">
          {selectedPhoto ? (
            <ExifPanel photo={selectedPhoto} previewSrc={previewSrc} />
          ) : (
            <p className="text-zinc-600 text-xs text-center mt-8">{t("exif.hint")}</p>
          )}
        </div>
      </FloatingPanel>
      </div>{/* close inner flex row */}
      {quickLook && selectedPhoto && (
        <QuickLook photo={selectedPhoto} thumbnail={thumbnails[selectedPhoto.path]}
          index={Math.max(0, sortedPhotos.findIndex((x) => x.path === selectedPhoto.path))}
          total={sortedPhotos.length} onClose={() => setQuickLook(false)} />
      )}
      <Dialog open={!!pendingMove} onOpenChange={(o) => { if (!o) setPendingMove(null); }}>
        <DialogContent className="w-[440px]">
          <DialogHeader>
            <DialogTitle>{t("finder.moveTo")}</DialogTitle>
            <DialogDescription>{pendingMove ? t("finder.confirmMove", { n: pendingMove.paths.length, dir: pendingMove.dest }) : ""}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button type="button" onClick={() => setPendingMove(null)} className="px-3 py-1.5 rounded-2xl border border-border text-sm hover:bg-muted">{t("finder.cancel")}</button>
            <button type="button" onClick={() => { const m = pendingMove; setPendingMove(null); if (m) void doMove(m.paths, m.dest); }}
              className="px-3 py-1.5 rounded-2xl border border-transparent bg-brand-solid hover:bg-brand-solid-hover text-on-brand-solid text-sm font-medium focus-ring">{t("finder.confirm")}</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {renamingPath && viewMode !== "list" && (() => {
        const photo = sortedPhotos.find((x) => x.path === renamingPath);
        if (!photo) return null;
        return (
          <Dialog open onOpenChange={(o) => { if (!o) setRenamingPath(null); }}>
            <DialogContent className="w-[420px]">
              <DialogHeader><DialogTitle>{t("finder.renameTitle")}</DialogTitle></DialogHeader>
              <input autoFocus defaultValue={photo.fileName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void renameCommit(photo, (e.target as HTMLInputElement).value.trim());
                  if (e.key === "Escape") setRenamingPath(null);
                }}
                className="w-full rounded-xl bg-zinc-800 px-3 py-2 text-sm text-zinc-100 outline-none ring-1 ring-emerald-500/50" />
            </DialogContent>
          </Dialog>
        );
      })()}
      <ShortcutSheet open={shortcutSheetOpen} onOpenChange={setShortcutSheetOpen} />
      <UpdateDialogHost />
      <ImportReportDialog
        report={importReport}
        onClose={() => setImportReport(null)}
        onOpenFolder={(dir) => invoke("open_folder", { path: dir })}
      />
      <ExportPicksDialog
        open={exportPicksOpen}
        onOpenChange={setExportPicksOpen}
        photos={photos}
        ratings={ratings}
        onPickDest={pickExportDest}
        onExport={runExport}
        onOpenFolder={(dir) => invoke("open_folder", { path: dir })}
      />
      {/* 图片查看器 — 双击打开 */}
      {viewerIndex !== null && sortedPhotos.length > 0 && (
        <PhotoViewer
          photos={sortedPhotos}
          index={viewerIndex}
          ratings={ratings}
          onRate={setRating}
          onClose={() => setViewerIndex(null)}
          originRect={viewerOrigin}
          gridFit={gridFit}
          thumbnails={thumbnails}
          selectedPaths={selectedPaths}
          onToggleSelect={toggleSelect}
          autoAdvance={autoAdvance}
          onUndo={undo}
          onRedo={redo}
          undoTargetPath={lastUndoPath}
          onUndoToast={(p, kind) => showToast(patchToast(t, p, kind))}
        />
      )}
      {/* Phase 5 · XMP 边车 ask 档的"问一次"弹窗。
          本地评分**已经写完**了 —— 这个框只决定"要不要落盘", 所以用户选"只写本机"
          不需要回滚任何东西; 直接关掉/按 Esc = 未作答(本会话不再问, 下次启动再问)。 */}
      <Dialog
        open={xmpAskPending}
        onOpenChange={(o) => { if (!o) resolveXmpAsk(null); }}
      >
        <DialogContent className="w-[460px]">
          <DialogHeader>
            <DialogTitle>{t("xmp.askTitle")}</DialogTitle>
            <DialogDescription>{t("xmp.askBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              onClick={() => resolveXmpAsk("off")}
              className="px-3 py-1.5 rounded-2xl border border-border text-sm hover:bg-muted"
            >
              {t("xmp.askNo")}
            </button>
            <button
              type="button"
              onClick={() => resolveXmpAsk("on")}
              className="px-3 py-1.5 rounded-2xl border border-transparent bg-brand-solid hover:bg-brand-solid-hover text-on-brand-solid text-sm font-medium focus-ring"
            >
              {t("xmp.askYes")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Phase 7 · "Lightroom 已在运行"。
          实测(本机 LrC 15.2.1) + FastRawViewer 作者的说明: Lightroom 已经在运行时,
          Adobe 会**忽略**命令行传进去的路径, 导入对话框停在它上一次的源上 —— 也就是说
          "跳转到这批照片"不会发生。唯一可靠的办法是**冷启动**(先关掉 LrC 再带路径启动)。
          LrC 15.2.1 不接受任何"礼貌"的关闭请求(实测 CloseMainWindow / taskkill 不带 /F /
          WM_CLOSE 三种都无效), 所以"强制关闭"会丢掉未保存的调整 ——
          这个决定只能由用户做, 因此这里给两个按钮, 而不是程序擅自杀进程。 */}
      <Dialog open={lrcAlreadyRunning} onOpenChange={(o) => { if (!o) setLrcAlreadyRunning(false); }}>
        <DialogContent className="w-[460px]">
          <DialogHeader>
            <DialogTitle>{t("lrc.runningTitle")}</DialogTitle>
            <DialogDescription>{t("lrc.runningBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setLrcAlreadyRunning(false)}
              className="px-3 py-1.5 rounded-2xl border border-border text-sm hover:bg-muted"
            >
              {t("lrc.runningRetry")}
            </button>
            <button
              type="button"
              disabled={lrcSending}
              onClick={forceCloseLightroomAndRetry}
              className="px-3 py-1.5 rounded-2xl border border-transparent bg-danger-strong hover:bg-danger-strong/90 disabled:bg-zinc-700 text-white text-sm font-medium"
            >
              {lrcSending ? t("lrc.sending") : t("lrc.runningForce")}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Phase 7 · 「导入到 LrC」这条链的模态进度提示。
          导入与启动 Lightroom 各自可能要几十秒, 期间必须有明确的"在干什么"。
          用户关掉它(或按 Esc)之后, 导入栏那行脉冲文字照旧显示 —— 反馈只是从模态降级为常驻。 */}
      <LrcProgressDialog
        phase={lrcPhase}
        imported={importDone}
        total={selectedPaths.size}
        open={lrcProgressOpen}
        onOpenChange={setLrcProgressOpen}
      />

      {/* mDNS 配对确认框(计划 2026-10-25 Task B2)。
          挂在应用根: 无论设置对话框开着哪一页、甚至完全没开, 手机发起的配对请求都要能
          被看到 —— 请求只活 60 秒, 藏在任何面板里都等于错过。 */}
      <PairingDialogHost />

      {/* 手机「同步」确认框（方案 A）：电脑允许后手机才会推拉。
          与配对弹窗同一条理由挂在应用根：请求只活 60 秒，藏在设置面板里等于错过。 */}
      <SyncDialogHost />

      {/* 轻提示 — 短暂出现、自动消失；失败红色 / 成功 emerald / 普通信息 zinc。
          通过 portal 挂到 body 顶层：对话框 / 菜单 / 面板各建各的 stacking context，
          留在应用根节点里时 z-index 再高也可能被盖住或被 overflow 裁掉。 */}
      {createPortal(
        <div
          ref={toastRef}
          role="status"
          aria-live="polite"
          aria-atomic="true"
          aria-hidden={!toast?.visible}
          className={`fixed top-16 left-1/2 px-4 py-2 rounded-2xl text-white text-sm shadow-2xl z-[9999] pointer-events-none ${
            toast?.tone === "error"
              ? "bg-danger-strong/90"
              : toast?.tone === "success"
                ? "bg-brand-solid"
                : "bg-zinc-700/95"
          }`}
          style={{ opacity: 0, visibility: "hidden", transform: "translate(-50%, -12px) scale(1.05, 0.94)" }}
        >
          {toast?.text}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Recursive folder tree item */
export default App;
