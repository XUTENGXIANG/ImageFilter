// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { invoke, convertFileSrc, Channel } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import i18n from "./i18n";
import type { DriveInfo, ScannedPhoto, FolderEntry, FolderNode, ImportProgress, AnalysisResult, FlagFilter, DecisionRead, DecisionWrite, WriteSummary, XmpProbe, ImportHistoryItem, ImportRule, ImportSummary, ExportSummary, LightroomProbe } from "./types";
import {
  EMPTY_HISTORY, applyRatingPatch, applySelectionPatch, patchPath,
  popRedo, popUndo, pushPatch,
  type History, type Patch,
} from "./undo";
import { HISTORY_MAX, DEFAULT_HISTORY_LIMIT } from "./import-history";
import {
  EMPTY_SCHEME, readScheme, writeScheme,
  type ImportScheme, type ImportSchemeApi,
} from "./import-rules";
import {
  XMP_MODE_STORAGE_KEY, XMP_QUEUE_LIMIT, buildDecisionWrite, dirOfPath, isDowngradeCandidate,
  mergeRemoteRatings, readXmpMode, remapRemoteDecisions,
  type XmpField, type XmpMode, type XmpNotice, type XmpStatus,
} from "./xmp";
import {
  lrcErrKey, planLrcImport, readLrcMode, writeLrcMode,
  type LrcNotice, type LrcPhase, type LrcSendMode, type LrcSentInfo,
} from "./lightroom";
import { SYNC_APPROVED_EVENT, SYNC_APPROVED_WINDOW_MS } from "./lib/sync";
import {
  mergeDuplicateResults, summarizeAnalysis, type AnalysisSummary,
} from "./analysis-summary";
import { logInfo, logWarn, logError, logSettingChange, describeError } from "./frontend-log";
import { createRatingsPersister, RATINGS_STORAGE_KEY, type RatingsPersister } from "./ratings-persist";
import { planThumbnails, shouldMergeLoad, THUMB_FLUSH_MAX, THUMB_FLUSH_MS } from "./thumb-batch";
import { perfProfile } from "./perf-settings";
import { readImportTemplate, readRenameStrategy } from "./app-settings";

/** AI 分析结束的一次性提示: seq 保证每次都重新触发 App 的 toast。 */
export type AnalysisNotice =
  | { seq: number; kind: "done"; summary: AnalysisSummary }
  | { seq: number; kind: "failed"; reason: string };

function entryToNode(entry: FolderEntry): FolderNode {
  return {
    name: entry.name,
    path: entry.path,
    photoCount: entry.photoCount,
    videoCount: entry.videoCount,
    subfolderCount: entry.subfolderCount,
    hasSubdirs: entry.hasSubdirs,
    children: entry.subfolders.map(entryToNode),
  };
}

/** 扩展 asset 协议访问范围（assetProtocol.scope 已收紧为空, 浏览时按需放行） */
function allowAssetDir(dir: string) {
  invoke("allow_asset_dir", { dirPath: dir }).catch(() => {});
}

function updateHasSubdirs(root: FolderNode | null, path: string, val: boolean): FolderNode | null {
  if (!root) return null;
  if (root.path === path) return { ...root, hasSubdirs: val };
  return { ...root, children: root.children.map((c) => updateHasSubdirs(c, path, val)!).filter(Boolean) };
}

function mergeChildren(
  root: FolderNode | null,
  parentPath: string,
  children: FolderNode[]
): FolderNode | null {
  if (!root) return null;
  if (root.path === parentPath) {
    const existingPaths = new Set(children.map((c) => c.path));
    const kept = root.children.filter((c) => !existingPaths.has(c.path));
    return { ...root, children: [...kept, ...children] };
  }
  return {
    ...root,
    children: root.children.map((c) => mergeChildren(c, parentPath, children)!).filter(Boolean),
  };
}

export function useScanner() {
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [selectedDrive, setSelectedDrive] = useState<string | null>(null);
  const [folderTree, setFolderTree] = useState<FolderNode | null>(null);
  const [activeFolder, setActiveFolder] = useState<string>("");
  const [photos, setPhotos] = useState<ScannedPhoto[]>([]);
  const [selectedPhoto, setSelectedPhoto] = useState<ScannedPhoto | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  // 缩略图镜像 + 在途打开任务: 大文件夹去重/攒批用(见 thumb-batch.ts)。
  // 镜像让 loadFolder 能算"哪些已有不用重发", 不把 thumbnails 放进回调依赖。
  const thumbnailsRef = useRef<Record<string, string>>({});
  const loadInFlightRef = useRef<{ path: string; promise: Promise<void> } | null>(null);
  const thumbGenRef = useRef(0);
  const [browsing, setBrowsing] = useState(false);
  const [loadingFolder, setLoadingFolder] = useState(false);

  // Multi-select state (Windows Explorer style)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  // Shift 范围选的锚点(上次点击的那张)。**故意用 ref 而不是 state**
  // (交接文档 §6 P2-6): 进依赖数组会让 handlePhotoClick 每次点击都换引用,
  // 卡片的 onToggle 随之换引用、双层 memo 全失效。
  // 只由 commitSelection 写、只由 handlePhotoClick 的 Shift 分支读, 都在事件处理器里,
  // 不参与渲染 —— 所以它**不许**出现在任何依赖数组里(放进去就等于退回 state)。
  const lastClickedRef = useRef<string | null>(null);
  // 选择集镜像: 撤销/重做与 clearSelection 要在不新增 useCallback 依赖的前提下读当前值
  // (加进依赖数组会让所有卡片的 onToggle 引用变化、双层 memo 失效 — 交接 §6 P2-6)。
  const selectedPathsRef = useRef<Set<string>>(selectedPaths);

  // 选择集的**唯一**写入 wrapper: 同步镜像 + 触发渲染。
  // 引用恒定(useCallback([]) + setState 引用稳定), 所以不会给任何回调引入新依赖。
  // 任何地方直接调 setSelectedPaths 都会让镜像过期 → 补丁的 prev 记错。
  const selectPaths = useCallback((next: Set<string>) => {
    selectedPathsRef.current = next;
    setSelectedPaths(next);
  }, []);

  // 后台计数请求代次 — 只有最新一次设备切换的计数结果才允许写回(见 browseDrive)

  // ═══ Phase 5 · XMP 边车(档位 / 待同步队列 / 合并 / 可写性探测) ═══════
  // 这一整块是"边车"的**唯一**入口: 想读盘/写盘/改档位都走这里。
  // 与 setRating 并列在 hook 内(docs 会话 ④ 的 B 条): 组件里不许出现
  // setRatings, 也不许直接 invoke("write_decisions")。
  const [xmpMode, setXmpModeState] = useState<XmpMode>(readXmpMode);
  // 档位镜像: setRating 必须是**引用稳定**的回调(档位一旦进依赖数组, 每次改档
  // 都会让所有卡片的 onRate 换引用、双层 memo 失效 —— 交接 §6 P2-6), 所以一律读 ref。
  const xmpModeRef = useRef<XmpMode>(xmpMode);
  // ask 档: 弹窗挂起中 / 本会话是否已经问过(未作答也算"问过了", 下次启动再问)
  const [xmpAskPending, setXmpAskPending] = useState(false);
  const xmpAskAnsweredRef = useRef(false);
  // 待同步队列: path → 要写的**字段集合**。src/xmp.ts 不变式 3: 不存值 ——
  // 值在 flush 时从 ratingsRef 现读, 于是连按十次 Ctrl+Z 只写一次盘。
  const xmpQueueRef = useRef<Map<string, Set<XmpField>>>(new Map());
  const xmpTimerRef = useRef<number | undefined>(undefined);
  const xmpInFlightRef = useRef(false);
  /**
   * 在途路径(已发 IPC、还没回执)。为什么队列之外还要这一份: `flushXmpQueue` 是在
   * **await 之前** `q.clear()` 的, 所以"发出去到回执"这段窗口里队列是空的 ——
   * 而手机的事件恰好可能落在里面(见 isXmpPending 与 src/xmp.ts::remapRemoteDecisions)。
   */
  const xmpInFlightPathsRef = useRef<Set<string>>(new Set());
  // 代次: 切文件夹后旧读盘结果必须整体丢弃
  const xmpGenRef = useRef(0);
  /**
   * 方案 A 的"本次同步已批准"窗口。
   *
   * 手机的同步请求在电脑上被允许之后，`sync-dialog` 派发一个 DOM 事件；这里在
   * 2 分钟内放行 `decisions-changed` 的远端合并，**即使** XMP 边车档位是 ask/off。
   * 这是"用户刚批准过这一次同步"的显式同意，不是把全局档位偷偷改掉。
   */
  const syncApprovedUntilRef = useRef(0);
  const xmpSeqRef = useRef(0);
  const xmpFailedRef = useRef<Set<string>>(new Set());
  const xmpNotifiedRef = useRef<Set<string>>(new Set());
  const xmpProbedRef = useRef<Map<string, XmpProbe>>(new Map());
  /** flush ↔ schedule 互相需要, 用 ref 打断(既不 TDZ 也不循环依赖) */
  const xmpFlushRef = useRef<() => void>(() => {});
  /** 当前文件夹(探测与降级提示都要知道"哪个目录不可写") */
  const activeFolderRef = useRef(activeFolder);
  /**
   * 提示/弹窗的**请求位**。
   * 为什么不用 state 直接更新: `queueXmpWrite` 可能在 setRating/undo 的
   * updater 里被调用, 而 updater 是**渲染期**执行的(StrictMode 还跑两次) ——
   * 在渲染期 setState 是禁忌。所以先写 ref, 再由下面那段"渲染期搬运"转成 state
   * (React 官方允许的"渲染期调整状态", 条件是当场清空 ref → 必然收敛, 不会死循环)。
   */
  const xmpNoticeRef = useRef<XmpNotice | null>(null);
  const xmpAskWantedRef = useRef(false);
  /** 给 App 的一次性提示(文案在 App 里用 i18n 拼 —— hook 不该依赖 i18n, 会话 ② 定) */
  const [xmpNotice, setXmpNotice] = useState<XmpNotice | null>(null);
  /** 星级本机落盘失败的一次性提示(seq 保证每次都重新触发 App 的 toast) */
  const [ratingsPersistNotice, setRatingsPersistNotice] = useState<{ seq: number } | null>(null);
  const ratingsPersisterRef = useRef<RatingsPersister | null>(null);
  if (ratingsPersisterRef.current === null) {
    ratingsPersisterRef.current = createRatingsPersister({
      onError: (err) => {
        logError(`星级本机落盘失败: ${describeError(err)}`);
        setRatingsPersistNotice((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
      },
    });
  }
  /** 星级落盘唯一入口: 防抖合并 + 失败告警(见 ratings-persist.ts) */
  const persistRatings = useCallback((next: Record<string, number>) => {
    ratingsPersisterRef.current?.persist(next);
  }, []);
  // 关窗前把防抖窗口里那份同步写掉, 不丢最后一批评分
  useEffect(() => {
    const flush = () => ratingsPersisterRef.current?.flush();
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, []);
  /** 设置页常驻状态行(不能只靠 toast: "这张卡不可写"要能随时回看) */
  const [xmpStatus, setXmpStatus] = useState<XmpStatus | null>(null);

  // 渲染期搬运: ref 请求 → state(幂等收敛, 见上面的注释)
  if (xmpNoticeRef.current) {
    const n = xmpNoticeRef.current;
    xmpNoticeRef.current = null;
    setXmpNotice(n);
  }
  if (xmpAskWantedRef.current) {
    xmpAskWantedRef.current = false;
    setXmpAskPending(true);
  }

  /**
   * 一次性提示: 同一个 (kind|code|目录) 每会话只弹一次 ——
   * 否则"卡写保护"就变成每次评分都弹一次错, 那是骚扰(docs §5.3 的要求是"可见", 不是"刷屏")。
   */
  const notifyXmp = useCallback((kind: XmpNotice["kind"], code: string | null, n = 0) => {
    const key = `${kind}|${code ?? "-"}|${activeFolderRef.current}`;
    if (xmpNotifiedRef.current.has(key)) return;
    xmpNotifiedRef.current.add(key);
    xmpSeqRef.current += 1;
    xmpNoticeRef.current = { seq: xmpSeqRef.current, kind, code, n };
  }, []);

  /** 只改档位状态(不探测、不 flush)。单独抽出来是为了断开 probe ↔ setXmpMode 的循环引用 */
  const applyXmpMode = useCallback((m: XmpMode) => {
    xmpModeRef.current = m;
    setXmpModeState(m);
    try { localStorage.setItem(XMP_MODE_STORAGE_KEY, m); } catch {}
  }, []);

  /** off 的语义是"完全不碰卡": 丢掉待同步队列与失败标记(严格零写盘, 保持 v1.0.x 行为) */
  const dropXmpQueue = useCallback(() => {
    xmpQueueRef.current.clear();
    xmpFailedRef.current.clear();
    window.clearTimeout(xmpTimerRef.current);
    xmpTimerRef.current = undefined;
    setXmpStatus((prev) => (prev ? { ...prev, pending: 0 } : prev));
  }, []);

  /**
   * 原始探测(无副作用), 结果进缓存。抽出来是为了两个用途:
   * ① 档位切到 on / 打开文件夹时先确认可写; ② **写入失败后重新探测** ——
   * 单文件只读与整卷写保护是同一个错误码, 只能靠"目录现在还可写吗"来区分。
   */
  const probeXmpTargetRaw = useCallback(async (dir: string): Promise<XmpProbe | null> => {
    if (!dir) return null;
    try {
      const p = await invoke<XmpProbe>("probe_xmp_target", { dirPath: dir });
      xmpProbedRef.current.set(dir, p);
      return p;
    } catch (err) {
      console.error("probe_xmp_target:", err);
      return null;
    }
  }, []);

  /** 防抖调度(600ms)。已有定时器就复用 —— 连续操作只落一次盘 */
  const scheduleXmpFlush = useCallback((delay = 600) => {
    if (xmpModeRef.current !== "on") return;
    if (xmpTimerRef.current !== undefined) return;
    xmpTimerRef.current = window.setTimeout(() => {
      xmpTimerRef.current = undefined;
      void xmpFlushRef.current();
    }, delay);
  }, []);

  /** 入队(幂等: Set 去重 → StrictMode 双调用安全) */
  const enqueueXmp = useCallback((path: string, fields: XmpField[]) => {
    const q = xmpQueueRef.current;
    let set = q.get(path);
    if (!set) {
      if (q.size >= XMP_QUEUE_LIMIT) {
        // 丢最旧的: Map 保持插入顺序, 第一个 key 就是最旧的
        const oldest = q.keys().next().value as string | undefined;
        if (oldest !== undefined) q.delete(oldest);
        notifyXmp("overflow", null, XMP_QUEUE_LIMIT);
      }
      set = new Set<XmpField>();
      q.set(path, set);
    }
    for (const f of fields) set.add(f);
    // 用户又改了这张 → 解除"本会话不再自动重试"的标记(新值值得再试一次)
    xmpFailedRef.current.delete(path);
  }, [notifyXmp]);

  /**
   * 真正落盘: 一次 IPC 提交队列里的所有 path(撤销风暴会在这里被合并成一条)。
   * 单项失败不影响其它项; 只有"整卷不可写"才降级 off(见 src/xmp.ts::isVolumeFatal)。
   */
  const flushXmpQueue = useCallback(async () => {
    window.clearTimeout(xmpTimerRef.current);
    xmpTimerRef.current = undefined;
    if (xmpModeRef.current !== "on") return;
    if (xmpInFlightRef.current) return; // 单飞: finally 里若队列非空会再排一次
    const q = xmpQueueRef.current;
    if (q.size === 0) return;

    const items: DecisionWrite[] = [];
    for (const [path, fields] of q) {
      if (xmpFailedRef.current.has(path)) continue; // 本会话不再自动重试
      items.push(buildDecisionWrite(path, fields, ratingsRef.current));
    }
    q.clear();
    if (items.length === 0) {
      setXmpStatus((prev) => (prev ? { ...prev, pending: 0 } : prev));
      return;
    }

    xmpInFlightRef.current = true;
    // 在途期间也要挡住事件合并(队列这时已经空了): 见 xmpInFlightPathsRef 的注释
    const inFlight = xmpInFlightPathsRef.current;
    for (const it of items) inFlight.add(it.path);
    try {
      const summary = await invoke<WriteSummary>("write_decisions", { items });
      const failures = summary?.failures ?? [];
      for (const f of failures) xmpFailedRef.current.add(f.path);
      if (failures.length > 0) notifyXmp("failed", failures[0].code, failures.length);
      const fatal = failures.find((f) => isDowngradeCandidate(f.code));
      if (fatal) {
        // ⚠️ **不能凭一次写入失败就降级**: 单个文件只读 / 单文件 ACL 与"整卷写保护"
        // 是同一个错误码(实机踩过: 把一个 .xmp 设成只读, 整个 on 档被关掉了, 而按
        // docs §6 的规矩"单文件问题不降级")。所以重新探测它所在的目录:
        // 探测说可写 → 只是那个文件的问题, 提示一次、档位不动;
        // 探测也说不可写 → 才是真的整目录不可写, 降级 off, 并把原因记进状态行
        // (否则用户只能在 4 秒的 toast 里瞥一眼原因)。
        const dir = dirOfPath(fatal.path);
        const p = await probeXmpTargetRaw(dir);
        if (p && !p.writable) {
          dropXmpQueue();
          applyXmpMode("off");
          setXmpStatus({ dir, writable: false, code: p.code ?? fatal.code, pending: 0, network: p.network, degraded: false });
          notifyXmp("downgraded", p.code ?? fatal.code, 0);
        }
      }
      setXmpStatus((prev) =>
        prev
          ? { ...prev, pending: xmpQueueRef.current.size, degraded: prev.degraded || !!summary?.degraded }
          : prev
      );
    } catch (err) {
      console.error("write_decisions:", err);
      notifyXmp("failed", "unknown", 0);
    } finally {
      for (const it of items) inFlight.delete(it.path);
      xmpInFlightRef.current = false;
      if (xmpModeRef.current === "on" && xmpQueueRef.current.size > 0) scheduleXmpFlush(0);
    }
  }, [applyXmpMode, dropXmpQueue, notifyXmp, probeXmpTargetRaw, scheduleXmpFlush]);
  xmpFlushRef.current = flushXmpQueue;

  /** 探测目录可写性(每个目录每会话只真探一次)。不可写 → 立刻降级 off + 一次性提示 */
  const probeXmpTarget = useCallback(async (dir: string) => {
    if (!dir) return;
    const cached = xmpProbedRef.current.get(dir);
    const p = cached ?? (await probeXmpTargetRaw(dir));
    if (!p) return;
    setXmpStatus({ dir, writable: p.writable, code: p.code, pending: xmpQueueRef.current.size, network: p.network, degraded: false });
    if (!p.writable) {
      dropXmpQueue();
      applyXmpMode("off");
      notifyXmp("downgraded", p.code, 0);
    }
  }, [applyXmpMode, dropXmpQueue, notifyXmp, probeXmpTargetRaw]);

  /** 用户在设置里改档位 */
  const setXmpMode = useCallback((m: XmpMode) => {
    logSettingChange("xmp-mode");
    if (m === "off") {
      applyXmpMode("off");
      dropXmpQueue();
      setXmpStatus(null);
      return;
    }
    if (m === "ask") {
      xmpAskAnsweredRef.current = false; // 显式选了"询问" → 允许再问一次
      applyXmpMode("ask");
      return;
    }
    xmpAskAnsweredRef.current = true;
    applyXmpMode("on");
    void probeXmpTarget(activeFolderRef.current); // 先确认可写; 不可写会自己降级回 off
    scheduleXmpFlush(0); // 把"询问"挂起期间入队的条目立刻写掉
  }, [applyXmpMode, dropXmpQueue, probeXmpTarget, scheduleXmpFlush]);

  /**
   * 一次"可能会写盘"的改动入口 —— setRating / undo / redo 都走这里。
   * off: 什么都不做(绝不碰卡); ask 未答: 请求弹一次窗; ask 已被忽略: 本会话不写。
   *
   * ⚠️ **只碰 ref**: 它会在 updater(渲染期)里被调用, 所以这里不许 setState
   * (弹窗走 xmpAskWantedRef + 渲染期搬运), 也不许有"读到旧 state 会写错值"的用法
   * (值到 flush 时才从镜像现读)。
   */
  const queueXmpWrite = useCallback((path: string, fields: XmpField[]) => {
    const mode = xmpModeRef.current;
    if (mode === "off") return;
    if (mode === "ask") {
      if (xmpAskAnsweredRef.current) return;
      // 本地**已经**写完, 弹窗只决定"要不要落盘" → 用户选"只写本机"时无需回滚任何东西
      xmpAskWantedRef.current = true;
      enqueueXmp(path, fields);
      return;
    }
    enqueueXmp(path, fields);
    scheduleXmpFlush();
  }, [enqueueXmp, scheduleXmpFlush]);

  /**
   * 回答 ask 档的弹窗。choice = "on"/"off"/null(直接关掉或按 Esc = 未作答):
   * 未作答时档位保持 ask, 但**本会话不再问**(下次启动再问)。
   */
  const resolveXmpAsk = useCallback((choice: "on" | "off" | null) => {
    // 已经作答过又收到一次"关闭"(受控对话框关闭时可能补一次 onOpenChange(false))
    // → 不要清掉刚刚入队的待写项。只有"真的没作答"才走忽略分支。
    if (choice === null && xmpAskAnsweredRef.current) {
      setXmpAskPending(false);
      return;
    }
    xmpAskAnsweredRef.current = true;
    setXmpAskPending(false);
    if (choice === "on") setXmpMode("on");
    else if (choice === "off") setXmpMode("off");
    else dropXmpQueue(); // 本会话忽略: 不写盘, 也不留脏队列
  }, [dropXmpQueue, setXmpMode]);

  /**
   * 合并结果落地(边车 → 本机 map)。**唯一允许"写 ratings 却不记补丁"的路径**
   * (docs 会话 ④ 的 B 条):
   *  · 它是**外部真值校准**, 不是用户操作 —— 逐个 path 调 setRating 会为每张被合并的
   *    照片造一条补丁: 2000 张就把 100 深的撤销栈冲爆, 用户按 Ctrl+Z 会撤到"合并"这一步;
   *  · 它必然发生在 loadFolder 的 clearHistory() 之后、任何用户操作之前, 所以栈里
   *    不可能有引用"合并前值"的补丁 —— 这条不变式是它安全的前提。
   */
  const applyMergedRatings = useCallback((next: Record<string, number>) => {
    ratingsRef.current = next;
    persistRatings(next);
    setRatings(next);
  }, [persistRatings]);

  // ═══ Phase 2 · 撤销/重做(patch stack) ═══════════════════════════════
  // 栈放 useState 而不是 useRef: 文档建议的 useRef 与"导出 canUndo/canRedo"
  // 自相矛盾 —— ref 不触发渲染, 那两个值会永远是首次渲染的 false(谎报)。
  // {undo, redo} 作为**一个** state 原子更新, 避免两次 setState 把栈撕裂。
  const [history, setHistory] = useState<History>(EMPTY_HISTORY);
  const [lastUndoPath, setLastUndoPath] = useState<string | null>(null);

  // 补丁记录: 只由 setRating / 勾选三条路径调用
  const recordPatch = useCallback((p: Patch) => {
    setHistory((prev) => pushPatch(prev, p));
  }, []);

  // 切文件夹 / 切设备必须清空两个栈(文档 Phase 2 关键陷阱): 否则会把 A 文件夹的
  // 评分/勾选撤销到 B 文件夹的展示上(勾选尤其危险: loadFolder 里已清空 selectedPaths,
  // 跨文件夹撤销会凭空造出一份选择)。必须**同步**调用, 不能放 effect ——
  // 切换途中按 Ctrl+Z 不能落到新列表上。
  const clearHistory = useCallback(() => {
    setHistory(EMPTY_HISTORY);
    setLastUndoPath(null);
  }, []);

  // 勾选变更的唯一提交口: 同步镜像 + 记补丁, 一步都不能漏
  // (漏了镜像 → 撤销读到旧选择集; 漏了补丁 → 该次勾选撤不回来)
  const commitSelection = useCallback((next: Set<string>, path: string) => {
    const prevPaths = [...selectedPathsRef.current];
    selectPaths(next);
    // 锚点同步写(不触发渲染): 三个分支(Ctrl / Shift / 单击)都走这里,
    // 锚点都指向"本次点击的 path" —— 与改 ref 之前逐字节一致:
    // Shift 连点 = 从上一个末端延伸/回缩。
    lastClickedRef.current = path;
    recordPatch({ kind: "selection", paths: [...next], prev: prevPaths, next: [...next] });
  }, [recordPatch, selectPaths]);

  const handlePhotoClick = useCallback((path: string, event: { ctrlKey: boolean; shiftKey: boolean }) => {
    const photoPaths = photos.map((p) => p.path);
    if (event.ctrlKey) {
      // Ctrl+click: toggle single
      const next = new Set(selectedPathsRef.current);
      if (next.has(path)) next.delete(path); else next.add(path);
      commitSelection(next, path);
    } else if (event.shiftKey && lastClickedRef.current) {
      // Shift+click: 范围选。锚点先从 ref 取到局部变量再算 —— 必须**先读后写**,
      // 因为 commitSelection 会把锚点改成"本次点击的 path"。
      // 注意: 基准仍是 photos(扫描顺序), 不是 sortedPhotos(可见顺序),
      // 所以开着筛选/按日期排序时范围"看起来不对"是**既有行为**, Phase 4 不改它
      // (要改得把可见顺序从 App 透传进 hook, 属另一次重构; 见 docs 4.3 遗留)。
      const anchor = lastClickedRef.current;
      const start = photoPaths.indexOf(anchor);
      const end = photoPaths.indexOf(path);
      // 锚点已不在列表里(跨文件夹、或被筛掉) → 与改前一样不产生任何补丁
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        commitSelection(new Set(photoPaths.slice(from, to + 1)), path);
      }
    } else {
      // 单击: 切换勾选(累积) — 连续点击多张照片保持已勾选的
      // (Shift 但锚点为 null 时也落到这里: 退化成普通点击, 不是静默无操作)
      const next = new Set(selectedPathsRef.current);
      if (next.has(path)) next.delete(path); else next.add(path);
      commitSelection(next, path);
    }
  }, [photos, commitSelection]);

  const selectAll = useCallback(() => {
    const all = photos.map((p) => p.path);
    const prevPaths = [...selectedPathsRef.current];
    const next = new Set(all);
    selectPaths(next);
    // 全选不移动 lastClicked 锚点(保持现状行为)
    recordPatch({ kind: "selection", paths: all, prev: prevPaths, next: all });
  }, [photos, recordPatch, selectPaths]);

  // Ctrl+A: 只选当前可见(筛选后)的照片, 不是文件夹全部
  const selectVisiblePaths = useCallback((paths: string[]) => {
    const prevPaths = [...selectedPathsRef.current];
    selectPaths(new Set(paths));
    recordPatch({ kind: "selection", paths, prev: prevPaths, next: paths });
  }, [recordPatch, selectPaths]);

  const clearSelection = useCallback(() => {
    const prevPaths = [...selectedPathsRef.current];
    const next = new Set<string>();
    selectPaths(next);
    recordPatch({ kind: "selection", paths: [], prev: prevPaths, next: [] });
  }, [recordPatch, selectPaths]);

  // Import state
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<ImportProgress[]>([]);
  const [importDone, setImportDone] = useState(0);
  const [importError, setImportError] = useState<string | null>(null);

  // ── Phase 6 / 6.1 · 导入历史 ────────────────────────────────────────
  // 状态放 hook 里(不是对话框里): 组件不许直接 invoke(会话 ④ 纪律), 且关掉对话框
  // 不该把已读到的数据丢掉 —— 重开要能立刻显示, 而不是再白等一次 IPC。
  // 只读列表, **不进撤销栈**(它反映磁盘既成事实, 不是用户操作)。
  const [historyItems, setHistoryItems] = useState<ImportHistoryItem[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  /** 读导入历史: 列表与总数两条命令并排发。失败只记 error, 绝不抛进调用方。 */
  const loadImportHistory = useCallback(async (limit: number) => {
    const lim = Math.max(1, Math.min(HISTORY_MAX, Math.floor(limit) || DEFAULT_HISTORY_LIMIT));
    setHistoryLoading(true);
    try {
      const [items, total] = await Promise.all([
        invoke<ImportHistoryItem[]>("get_import_history", { limit: lim }),
        invoke<number>("count_import_history"),
      ]);
      setHistoryItems(items);
      setHistoryTotal(total);
      setHistoryError(null);
    } catch (err) {
      console.error("loadImportHistory failed:", err);
      setHistoryError(String(err));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  // AI analysis
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<Record<string, AnalysisResult>>({});
  // 分析结果镜像: runAnalysis 的增量合并要在"进入分析时"读到当前 map(见其注释),
  // 与 ratingsRef / selectedPathsRef 同款纪律。
  const analysisRef = useRef<Record<string, AnalysisResult>>(analysis);
  /** 分析结果的唯一写入口: 镜像与 state 一起更新, 不许分开写 */
  const commitAnalysis = useCallback((next: Record<string, AnalysisResult>) => {
    analysisRef.current = next;
    setAnalysis(next);
  }, []);
  // 分析结束提示(汇总/失败)。徽标只在有问题时出现, 全正常时界面毫无变化,
  // 用户会以为"分析不输出" —— 跑完必须有一句明确结果, 失败也不能只打 console。
  const [analysisNotice, setAnalysisNotice] = useState<AnalysisNotice | null>(null);
  const analysisNoticeSeq = useRef(0);
  // Ratings & sort
  const [ratings, setRatings] = useState<Record<string, number>>(() => {
    try { return JSON.parse(localStorage.getItem(RATINGS_STORAGE_KEY) || "{}"); }
    catch { return {}; }
  });
  const [sortBy, setSortBy] = useState<"name" | "type" | "date">("name");
  const [starFilter, setStarFilter] = useState(0); // 0=all, 1-5=filter
  // ── 筛选维度 + 排序方向 ──────────────────────────────────────────────
  // 都是**纯视图状态**: 不落盘、不入撤销栈(与 starFilter 同待遇, docs 4.5)。
  // 语义: 星级 = ≥N星; 分析 = all 不过滤,
  // 其余要求"有分析结果且命中"(没分析过的一律不算, 这就是"未分析"提示的存在理由)。
  const [flagFilter, setFlagFilter] = useState<FlagFilter>("all");
  // asc = "今天的观感"(name/type A→Z, date 新→旧), desc = 反转比较器。
  // 刻意不把 asc 理解成字面"旧→新": 否则第一次切到日期排序就会觉得排序反了(docs 4.5)。
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // 评分镜像: 撤销/重做要在调用处同步读到"当前星级", 不能等 re-render
  // (理由见下面 undo 的注释); 同时它让 setRating 无需依赖 ratings,
  // 避免所有卡片的 onRate 换引用、双层 memo 失效。
  const ratingsRef = useRef<Record<string, number>>(ratings);

  const setRating = useCallback((path: string, stars: number) => {
    // 无变化早退(与下层 updater 里那条双保险): 因为下面的边车入队写在 updater **之外**
    if ((ratingsRef.current[path] ?? 0) === stars) return;
    setRatings((prev) => {
      const before = prev[path] ?? 0;
      // 无变化早退: 既避免多余渲染, 也让"连点同一颗星"根本不产生补丁
      // (viewer 星条第二次点击会传 0, 这里挡住的是真正的重复赋值)
      if (before === stars) return prev;
      recordPatch({ kind: "rating", path, prev: before, next: stars });
      const next = { ...prev, [path]: stars };
      // 副作用写在 updater 内是既有写法(localStorage 本来就在这里), 但 React 19
      // StrictMode(main.tsx 有 <React.StrictMode>)会把 updater 调两次 —— 所以
      // pushPatch 必须做栈顶去重, 且去重判据只比较稳定原语(见 src/undo.ts 文件头)。
      ratingsRef.current = next;
      persistRatings(next);
      return next;
    });
    // Phase 5: 入队边车。**必须在 updater 之外** —— updater 是渲染期跑的(StrictMode 还跑
    // 两次), 在里面调 setState(弹窗/状态)就变成渲染期更新。队列是 Set, 重复入队无副作用;
    // 值到 flush 时才现读, 所以"这里读到稍旧的镜像"也不会写错值。
    queueXmpWrite(path, ["rating"]);
  }, [recordPatch, queueXmpWrite, persistRatings]);

  // 撤销 / 重做: 只回放补丁, 评分仍汇流到 setRating 的同一份 localStorage key
  //
  // 为什么要用 ratingsRef 而不是闭包里的 ratings: React 的 state 更新是异步的,
  // 同一 tick 内连按两次 Ctrl+Z(keydown 连发)若从闭包里的 ratings 求逆, 两次会读到
  // 同一份旧值 —— 第二条补丁被静默吞掉, 用户看到"按了没反应"。
  // 镜像在 updater 内赋值, 与既有的 localStorage.setItem 同款写法
  // (StrictMode 双调用只是幂等写两次同一个值, 且 applied 只被赋同一个补丁)。
  const undo = useCallback((): Patch | null => {
    let applied: Patch | null = null;
    setHistory((prev) => {
      const { patch, history: next } = popUndo(prev);
      if (!patch) return prev;
      applied = patch;
      if (patch.kind === "rating") {
        const next$ = applyRatingPatch(ratingsRef.current, patch);
        if (next$ !== ratingsRef.current) {
          ratingsRef.current = next$;
          persistRatings(next$);
          setRatings(next$);
        }
        // Phase 5: **撤销/重做也要回写边车**(docs 会话 ④ 的 A 条) —— 否则下一次读盘
        // (或 Lightroom)会把撤掉的值复活, 用户看到"我明明撤了它自己又回来了"。
        // 与普通修改走同一条队列: 连撤十次会被合并成一次写(队列只存 path + 字段),
        // 所以这里不需要任何节流。放在 updater 内是安全的 —— queueXmpWrite 只碰 ref。
        queueXmpWrite(patch.path, ["rating"]);
      } else {
        const next$ = applySelectionPatch(selectedPathsRef.current, patch);
        if (next$ !== selectedPathsRef.current) selectPaths(next$);
      }
      return next;
    });
    // 让查看器能回到"被撤销的那张"(自动前进可能已经把用户带到下一张了);
    // 用 state 而不是 ref: 它要在同一次提交里被 App 作为 prop 传给查看器
    const target = applied ? patchPath(applied) : null;
    if (target) setLastUndoPath(target);
    return applied;
  }, [queueXmpWrite, persistRatings]);

  const redo = useCallback((): Patch | null => {
    let applied: Patch | null = null;
    setHistory((prev) => {
      const { patch, history: next } = popRedo(prev);
      if (!patch) return prev;
      applied = patch;
      // 重做 = 把补丁的 prev/next 对调后再回放(生成新对象, 不改动栈里那份)
      if (patch.kind === "rating") {
        const next$ = applyRatingPatch(ratingsRef.current, { kind: "rating", path: patch.path, prev: patch.next, next: patch.prev });
        if (next$ !== ratingsRef.current) {
          ratingsRef.current = next$;
          persistRatings(next$);
          setRatings(next$);
        }
        queueXmpWrite(patch.path, ["rating"]); // 同 undo: 重做也要落到边车
      } else {
        const next$ = applySelectionPatch(selectedPathsRef.current, { kind: "selection", paths: patch.paths, prev: patch.next, next: patch.prev });
        if (next$ !== selectedPathsRef.current) selectPaths(next$);
      }
      return next;
    });
    const target = applied ? patchPath(applied) : null;
    if (target) setLastUndoPath(target);
    return applied;
  }, [queueXmpWrite, persistRatings]);

  const canUndo = useMemo(() => history.undo.length > 0, [history]);
  const canRedo = useMemo(() => history.redo.length > 0, [history]);

  const [destDir, setDestDir] = useState<string | null>(null);
  const [customFolder, setCustomFolder] = useState("");
  const [useCustomFolder, setUseCustomFolder] = useState(false);
  const [importResult, setImportResult] = useState<ImportSummary | null>(null);
  // 导入完成报告(弹窗): 与 importResult(导入栏四行明细, 5 秒自动消失)分开 ——
  // 报告要等用户看完手动关, 含失败明细/总大小/耗时。LrC 链不弹(那边有自己的进度框)。
  const [importReport, setImportReport] = useState<ImportSummary | null>(null);

  // ── Phase 6 / 6.2 · 命名方案(import_rules) ──────────────────────────
  // 模板 + 方案名**同一次提交**更新(半更新会写出"名字对不上模板"的假状态)。
  // 初始值来自 localStorage: 没有键 → ""/""(平铺 + 原名) = 升级前的既有行为。
  // **不套用 DB 里 is_default=1 的"默认"方案**: 那条是 {date}, 套上会让老用户
  // 的归档结构突变(与"按序号重命名"不得改默认行为是同一条红线, docs 6.2)。
  const [scheme, setScheme] = useState<ImportScheme>(() => readScheme() ?? EMPTY_SCHEME);
  const [rules, setRules] = useState<ImportRule[]>([]);
  const [schemeError, setSchemeError] = useState<string | null>(null);

  const commitScheme = useCallback((next: ImportScheme) => {
    writeScheme(next);
    setScheme(next);
  }, []);

  /** 手改模板 = 自定义(名字清空): 方案名必须诚实反映"现在这套模板来自哪" */
  const setFolderRule = useCallback(
    (v: string) => commitScheme({ name: null, folder: v, file: scheme.file }),
    [commitScheme, scheme.file]
  );
  const setFileRule = useCallback(
    (v: string) => commitScheme({ name: null, folder: scheme.folder, file: v }),
    [commitScheme, scheme.folder]
  );

  /** 拉方案列表(惰性: 首次展开高级选项时调)。失败只记提示, 不抛。 */
  const loadRules = useCallback(async () => {
    try {
      setRules(await invoke<ImportRule[]>("get_rules"));
      setSchemeError(null);
    } catch (err) {
      console.error("loadRules failed:", err);
      setSchemeError(String(err));
    }
  }, []);

  /**
   * 选中方案: 只写两个模板。`customFolder`/`useCustomFolder` **不动** —— 子文件夹是
   * 正交的开关, 而 import_rules 表里也没有这一列(save_rule 只有两个模板参数)。
   */
  const pickScheme = useCallback((name: string | null) => {
    logSettingChange("import-scheme-pick");
    if (!name) {
      commitScheme(EMPTY_SCHEME); // "自定义(不套用方案)" = 回到平铺 + 原名
      return;
    }
    const rule = rules.find((r) => r.name === name);
    if (!rule) return; // 理论上到不了(schemeOptions 会补上当前名); 宁可什么都不做
    commitScheme({ name: rule.name, folder: rule.folderTemplate, file: rule.fileTemplate });
  }, [commitScheme, rules]);

  /** 另存为: 把当前两个模板存成一个具名方案(同名 = 原地覆盖, 见 db.rs 的 upsert_rule) */
  const saveScheme = useCallback(async (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    try {
      await invoke<number>("save_rule", {
        name: trimmed,
        folderTemplate: scheme.folder,
        fileTemplate: scheme.file,
      });
      setRules(await invoke<ImportRule[]>("get_rules")); // 权威: 重拉(含新 id 与顺序)
      logSettingChange("import-scheme-save");
      commitScheme({ name: trimmed, folder: scheme.folder, file: scheme.file });
      setSchemeError(null);
      return true;
    } catch (err) {
      console.error("saveScheme failed:", err);
      setSchemeError(String(err));
      return false;
    }
  }, [commitScheme, scheme.folder, scheme.file]);

  // 可见区域全图预加载开关（App 中由 IntersectionObserver 触发）
  const [preloadFull, setPreloadFull] = useState(() => {
    try { return localStorage.getItem("imagefilter-preload-full") === "true"; } catch { return false; }
  });
  const togglePreloadFull = useCallback(() => {
    logSettingChange("preload-full");
    setPreloadFull((prev) => {
      const next = !prev;
      try { localStorage.setItem("imagefilter-preload-full", String(next)); } catch {}
      return next;
    });
  }, []);

  // 评分后自动前进（默认开）。与 preloadFull 同款：父组件持有状态、立即写 localStorage。
  // key 用 imagefilter-auto-advance：只有显式 "false" 才算关, 缺省/损坏一律当开。
  // 注意不要改成 useLocalStorageSetting<boolean>: 那个 hook 用 String(v) 存、原样读回字符串,
  // "false" 是真值 → 开关会永远关不掉。
  const [autoAdvance, setAutoAdvance] = useState(() => {
    try { return localStorage.getItem("imagefilter-auto-advance") !== "false"; } catch { return true; }
  });
  const toggleAutoAdvance = useCallback(() => {
    logSettingChange("auto-advance");
    setAutoAdvance((prev) => {
      const next = !prev;
      try { localStorage.setItem("imagefilter-auto-advance", String(next)); } catch {}
      return next;
    });
  }, []);

  // ═══ Phase 7 · Lightroom Classic 衔接(模式 2: 打开导入对话框) ═════════
  //
  // 只做两件事: 探测 LrC 装在哪(启动时一次), 把"选中照片所在的**那一个**文件夹"
  // 交给 lightroom.exe。**不驱动 LrC、不等结果** —— 见 src-tauri/src/lightroom.rs。
  //
  // probe 结果决定 UI: found=false 时导入栏那个按钮整个隐藏(对没装 LrC 的用户
  // 不该出现一个点了只会报错的按钮)。
  const [lrcProbe, setLrcProbe] = useState<LightroomProbe | null>(null);
  const [lrcMode, setLrcModeState] = useState<LrcSendMode>(readLrcMode);
  /** true = 正在"导入 + 启动 LrC"这一整条链上(按钮显示"启动中…"并禁用) */
  const [lrcSending, setLrcSending] = useState(false);
  /**
   * "导入 LrC"的互斥闸门。
   *
   * 为什么不用 state: 这个函数里要 `await pickDestDir()`(可能弹原生目录选择器)
   * 与 `await import_photos`, 期间用户可能再点一次。用 ref 是**同步**的, 双击也挡得住;
   * state 要等重渲染才生效(交接 §4.2 那套"原子代次/标志"的同一个理由)。
   */
  const lrcImportingRef = useRef(false);
  /** 成功提示(含"是否另建了子文件夹") */
  const [lrcSent, setLrcSent] = useState<LrcSentInfo | null>(null);
  /**
   * true = 上次尝试时 Lightroom 正在运行, 于是路径参数被 Adobe 忽略。
   * 前端据此弹一个对话框, 让用户在"关掉 LrC 再试"与"强制关闭并继续"之间选 ——
   * **绝不擅自杀用户的进程**(未保存的调整会丢, 这个决定必须由用户做)。
   */
  const [lrcAlreadyRunning, setLrcAlreadyRunning] = useState(false);
  /**
   * 这条链走到哪一步。导入与启动各自可能要几十秒, 中间不给反馈用户会以为按钮没反应。
   * "launching" 期间界面会明确显示"正在启动 Lightroom…"。
   */
  const [lrcPhase, setLrcPhase] = useState<LrcPhase>("idle");
  /** 失败提示的请求位 + state: 与 xmpNotice 同款(不在渲染期 setState) */
  const lrcNoticeRef = useRef<LrcNotice | null>(null);
  const lrcSeqRef = useRef(0);
  const [lrcNotice, setLrcNotice] = useState<LrcNotice | null>(null);
  // 渲染期搬运
  if (lrcNoticeRef.current) {
    const n = lrcNoticeRef.current;
    lrcNoticeRef.current = null;
    setLrcNotice(n);
  }

  const setLrcMode = useCallback((m: LrcSendMode) => {
    logSettingChange("lightroom-mode");
    setLrcModeState(m);
    writeLrcMode(m);
  }, []);

  /** 启动时探一次。失败/找不到都不报错(功能整体隐藏), 只在控制台留一行。 */
  const probeLightroom = useCallback(async () => {
    try {
      const p = await invoke<LightroomProbe>("probe_lightroom");
      setLrcProbe(p);
    } catch (err) {
      console.error("probe_lightroom:", err);
      setLrcProbe({ found: false, exe: null, source: null, running: false });
    }
  }, []);

  const notifyLrc = useCallback((code: string, n = 0) => {
    lrcSeqRef.current += 1;
    lrcNoticeRef.current = { seq: lrcSeqRef.current, code: lrcErrKey(code), n };
  }, []);

  /**
   * 导入的共用实现(startImport 与 importToLightroom 都走这里)。
   *
   * 抽出来的唯一理由: 两条路径必须**行为完全一致**(同样的进度、同样的错误处理、
   * 同样的 ImportSummary 口径) —— 复制一份实现迟早会漂移。
   *
   * @param destOverride  指定目标目录; 不传则用当前 destDir
   * @param folderOverride 指定文件夹模板; 不传则用当前方案
   * @returns 成功时返回 ImportSummary; 失败时已提示并返回 null(调用方直接 return)
   */
  const runImport = useCallback(
    async (
      paths: string[],
      destOverride?: string,
      folderOverride?: string,
      showReport = true
    ): Promise<ImportSummary | null> => {
      const dest = destOverride ?? destDir;
      if (!dest || paths.length === 0) return null;
      logInfo(`导入开始(前端): count=${paths.length} dest=${dest}`);
      const importStartedAt = performance.now();

      setImporting(true);
      setImportProgress([]);
      setImportDone(0);

      const onProgress = new Channel<ImportProgress>();
      onProgress.onmessage = (p: ImportProgress) => {
        if (p.status === "done") setImportDone((n) => n + 1);
        // 只保留最近 100 条, 避免大导入时数组/重渲染无限增长
        setImportProgress((prev) => {
          const next = prev.length >= 100 ? prev.slice(prev.length - 99) : prev;
          return [...next, p];
        });
      };

      try {
        // Phase 6 / 6.3: 返回值是 ImportSummary(契约变更)。计数口径**归 Rust**,
        // 前端不再做 `paths.length - count` —— 那个算法把"跳过"错算成了"失败"。
        //
        // customFolder 一律为空: "导入到子文件夹"是用户在高级选项里的选择, 而 Phase 7
        // 已经用自己的子文件夹机制处理了"目标非空"的情况, 两者叠加会多套一层。
        const summary = await invoke<ImportSummary>("import_photos", {
          filePaths: paths,
          destDir: dest,
          folderTemplate: folderOverride ?? (readImportTemplate() || scheme.folder),
          renameStrategy: readRenameStrategy(),
          fileTemplate: scheme.file,
          customFolder: "",
          onProgress,
        });
        logInfo(
          `导入完成(前端): imported=${summary.imported} skipped=${summary.skipped} failed=${summary.failed} elapsedMs=${Math.round(performance.now() - importStartedAt)}`,
        );
        setImportError(null);
        setImportResult(summary);
        setTimeout(() => setImportResult(null), 5000);
        if (showReport) setImportReport(summary);
        return summary;
      } catch (err: any) {
        logWarn(`导入失败(前端): ${describeError(err)}`);
        console.error("import failed:", err);
        setImportError(String(err));
        return null;
      } finally {
        setImporting(false);
      }
    },
    [destDir, scheme.folder, scheme.file]
  );

  const startImport = useCallback(
    async (paths: string[]) => {
      // 手动导入清掉上一次"导入后交给 LrC"的残留提示, 免得两条信息同时挂在导入栏上
      setLrcSent(null);
      await runImport(paths);
    },
    [runImport]
  );

  // 探测一次即可: 装/卸 Lightroom 属于"下次启动才对"的变化, 不做轮询
  useEffect(() => {
    void probeLightroom();
  }, [probeLightroom]);

  const detectDrives = useCallback(async () => {
    try {
      const list = await invoke<DriveInfo[]>("detect_drives");
      // 5 秒一轮的轮询**必须**比较后再 set: 无条件 setDrives 每次都给出一个新数组引用,
      // 依赖 drives 的 memo 全部失效 → 千行的 App 每 5 秒整棵重渲染一次, 哪怕毫无变化。
      // 返回 prev 时 React 会直接跳过这次更新。
      setDrives((prev) =>
        prev.length === list.length &&
        prev.every(
          (d, i) =>
            d.mountPoint === list[i].mountPoint &&
            d.label === list[i].label &&
            d.driveType === list[i].driveType &&
            d.available === list[i].available
        )
          ? prev
          : list
      );
    } catch (err) {
      console.error("detect_drives failed:", err);
    }
  }, []);

  const browseDrive = useCallback(async (mountPoint: string) => {
    clearHistory(); // 切设备清空撤销栈(见 clearHistory 注释)
    xmpGenRef.current += 1; // Phase 5: 换设备 → 作废在途的边车读取
    activeFolderRef.current = "";
    lastClickedRef.current = null; // 换列表 → Shift 锚点作废(同 loadFolder, 见 docs 4.3)
    setBrowsing(true);
    setSelectedDrive(mountPoint);
    allowAssetDir(mountPoint); // asset 协议按需放行该设备
    setPhotos([]);
    setThumbnails({});
    setSelectedPhoto(null);
    setFolderTree(null);
    setActiveFolder("");

    logInfo(`打开设备: ${mountPoint}`);
    try {
      const entry = await invoke<FolderEntry>("browse_directory", { dirPath: mountPoint });
      logInfo(
        `设备浏览完成: subfolders=${entry.subfolderCount} photos=${entry.photoCount} videos=${entry.videoCount}`,
      );
      const root: FolderNode = {
        name: i18n.t("devices.root"),
        path: mountPoint,
        photoCount: entry.photoCount,
        videoCount: entry.videoCount,
        subfolderCount: entry.subfolderCount,
        hasSubdirs: entry.hasSubdirs,
        children: entry.subfolders.map(entryToNode),
      };
      setFolderTree(root);
    } catch (err) {
      logWarn(`设备浏览失败: ${describeError(err)}`);
      console.error("browse_directory failed:", err);
    } finally {
      setBrowsing(false);
    }
  }, []);

  const loadFolderInner = useCallback(async (folderPath: string, force = false) => {
    clearHistory(); // 切文件夹清空撤销栈(见 clearHistory 注释), 必须在第一个 await 之前
    // Phase 5: 作废在途的边车读取(旧结果一律丢弃), 并记住当前目录(探测/降级提示要用)
    xmpGenRef.current += 1;
    activeFolderRef.current = folderPath;
    setLoadingFolder(true);
    setActiveFolder(folderPath);
    allowAssetDir(folderPath); // asset 协议按需放行该文件夹
    setPhotos([]);
    if (force) { thumbnailsRef.current = {}; setThumbnails({}); }
    setSelectedPhoto(null);
    selectPaths(new Set()); // 必须走 wrapper: 否则选择集镜像会留着上一个文件夹的勾选
    // Shift 锚点也作废: 旧路径不在新列表里, 留着只会让 Shift 点击变成"没反应"
    // (改 ref 之前 lastClicked 状态同样跨文件夹残留 —— 顺手修掉这个死点击)
    lastClickedRef.current = null;

    logInfo(`打开文件夹: ${folderPath}`);
    const scanStartedAt = performance.now();
    try {
      const [photosList, subEntry] = await Promise.all([
        invoke<ScannedPhoto[]>("scan_directory", { dirPath: folderPath }),
        invoke<FolderEntry>("browse_directory", { dirPath: folderPath }).catch(() => null),
      ]);

      setPhotos(photosList);
      logInfo(
        `扫描完成: total=${photosList.length} raw=${photosList.filter((x) => x.isRaw).length} video=${photosList.filter((x) => x.isVideo).length} subfolders=${subEntry?.subfolderCount ?? -1} elapsedMs=${Math.round(performance.now() - scanStartedAt)}`,
      );

      // Phase 5 · 边车 → 本地 合并(docs §5.2): 必须在 scan_directory **之后**、
      // 渲染之前完成。加载态(spinner)盖住这段时间, 用户看不到星级"跳一下";
      // 放到 effect 里则会先按旧值算一遍 sortedPhotos(≥N★ 筛选), 网格先错再改。
      // 只有 on 档才读卡(ask 未答前不碰卡; off 绝不碰卡)。
      if (xmpModeRef.current === "on" && photosList.length > 0) {
        const myGen = xmpGenRef.current;
        try {
          const remotes = await invoke<DecisionRead[]>("read_decisions", {
            filePaths: photosList.map((p) => p.path),
          });
          // 代次不符 = 用户已经切到别的文件夹 → 整体丢弃(含"回写 localStorage")
          if (myGen === xmpGenRef.current) {
            const r = mergeRemoteRatings(ratingsRef.current, remotes);
            if (r.changed.length > 0) applyMergedRatings(r.map);
          }
        } catch (err) {
          console.error("read_decisions:", err);
        }
      }

      if (photosList.length > 0) {
        // 大文件夹调度: 已有缩略图不重发(重开秒开), 前 96 张可视优先,
        // 其余后台补齐; 进度攒批 80ms/64 张一次 setState —— 旧实现逐张
        // {...prev} 让 958 张触发 958 次整表复制+网格重渲染, 越出越卡。
        // 卡片淡入(materialize)不变, 攒批只合并状态提交不砍动画。
        const gen = ++thumbGenRef.current;
        const perf = perfProfile();
        const plan = planThumbnails(photosList.map((p) => p.path), thumbnailsRef.current, force, perf.priorityCount);
        if (plan.skipped > 0) logInfo(`缩略图缓存命中跳过: ${plan.skipped}/${photosList.length}`);
        const pending: Record<string, string> = {};
        let flushTimer: number | undefined;
        const flush = () => {
          flushTimer = undefined;
          if (gen !== thumbGenRef.current || Object.keys(pending).length === 0) return;
          const batch = { ...pending };
          for (const k of Object.keys(pending)) delete pending[k];
          thumbnailsRef.current = { ...thumbnailsRef.current, ...batch };
          setThumbnails(thumbnailsRef.current);
        };
        const runBatch = (paths: string[]) => {
          if (paths.length === 0) return Promise.resolve();
          const onProgress = new Channel<[string, string]>();
          onProgress.onmessage = ([src, diskPath]: [string, string]) => {
            if (gen !== thumbGenRef.current) return; // 已切文件夹, 旧结果丢弃
            // 空路径 = 后端失败哨兵: 标失败态, 卡片可点重试
            pending[src] = diskPath ? convertFileSrc(diskPath) : "__err__";
            if (Object.keys(pending).length >= THUMB_FLUSH_MAX) {
              window.clearTimeout(flushTimer); flush();
            } else if (flushTimer === undefined) {
              flushTimer = window.setTimeout(flush, THUMB_FLUSH_MS);
            }
          };
          return invoke("batch_thumbnails", { filePaths: paths, maxSize: 300, workersCap: perf.workersCap, onProgress })
            .then(() => flush())
            .catch((err) => console.error("batch_thumbnails:", err));
        };
        void runBatch(plan.priority).then(() => {
          if (gen === thumbGenRef.current) return runBatch(plan.rest);
        });
      }

      if (subEntry) {
        const hasKids = subEntry.subfolders.length > 0;
        setFolderTree((prev) => {
          let tree = mergeChildren(prev, folderPath, subEntry.subfolders.map(entryToNode));
          tree = updateHasSubdirs(tree, folderPath, hasKids);
          return tree;
        });
      }
    } catch (err) {
      logWarn(`打开文件夹失败: ${describeError(err)}`);
      console.error("loadFolder failed:", err);
    } finally {
      setLoadingFolder(false);
    }
    // Phase 5: on 档下每次打开文件夹都确认一次目标可写(每个目录每会话只真探一次)。
    // 不放在 browseDrive(浏览设备树)里: 那时还没有照片, 无谓地碰卡。
    if (xmpModeRef.current === "on") void probeXmpTarget(folderPath);
  }, [applyMergedRatings, probeXmpTarget]);

  // 同目录短时重复打开合并到在途任务(日志实测 1.5s 内两次 browse+两次
  // batch_thumbnails 全量重跑); F5 强制刷新走 force 绕过。
  const loadFolder = useCallback((folderPath: string, opts?: { force?: boolean }) => {
    const force = opts?.force ?? false;
    const inFlight = loadInFlightRef.current;
    if (inFlight && shouldMergeLoad(inFlight.path, folderPath, force)) {
      logInfo(`打开文件夹合并到在途任务: ${folderPath}`);
      return inFlight.promise;
    }
    const promise = loadFolderInner(folderPath, force).finally(() => {
      if (loadInFlightRef.current?.promise === promise) loadInFlightRef.current = null;
    });
    loadInFlightRef.current = { path: folderPath, promise };
    return promise;
  }, [loadFolderInner]);

  /**
   * 「这个**桌面键**还有没落盘的本地改动?」—— 事件合并的跳过判据。
   *
   * 两份都要算: `xmpQueueRef`(还在 600ms 防抖里, 没发 IPC)与 `xmpInFlightPathsRef`
   * (已经发出去、还没回执 —— flush 在 await **之前**就 `q.clear()` 了, 只看队列漏这一段)。
   * 两者都是 ref, 所以这个回调引用稳定, 不会让 listen 反复重订阅。
   *
   * 为什么值得单独挡: 桌面端的合并契约是"边车有值就覆盖本地"(src/xmp.ts 不变式 2),
   * 而这里的事件来自**别的设备**。用户在电脑上改了 4★、手机上同一秒改成 2★, 若直接合并,
   * 电脑上会先显示 2★, 而 flush 随后又把 4★ 写回卡 —— 界面与卡不一致, 且没有任何东西
   * 会把它改回来。跳过之后: 用户看到的是自己的 4★, 卡上也是 4★(本地意图赢, 与手机端
   * "本地意图永远赢"的取向一致)。
   */
  const isXmpPending = useCallback(
    (desktopKey: string) =>
      xmpQueueRef.current.has(desktopKey) || xmpInFlightPathsRef.current.has(desktopKey),
    []
  );

  // 手机端改了评分 → 服务端发事件(`decisions-changed`, 见 src-tauri/src/lib.rs 的
  // `decisions_notifier`)→ 这里读回那几条边车并合并到本机 map。
  //
  // 复用 loadFolder 用的**同一个** merge 函数 + 落地函数, 所以撤销栈的既有不变式不受
  // 影响(**不许**逐个 path 调 setRating: 2000 张会把 100 深的撤销栈冲爆 —— 这条理由原样写在
  // `applyMergedRatings` 的注释里)。事件里只带 paths, 决策值仍然由 `read_decisions` 从边车读,
  // 与手机端写下去的是同一份真值。
  //
  // 与 loadFolder 的两处**刻意对齐**(原先都漏了, 见 desktop-key-map 的说明):
  //   ① 档位闸门: 只有 on 档才读卡/落地;
  //   ② 键空间: 事件里的路径是服务端 canonicalize 过的 `\\?\...`, 必须先映射回桌面端
  //      自己的朴素键再合并, 并跳过还有未落盘改动的键。
  //
  // `listen` 走动态 import: `@tauri-apps/api/event` 只在真实 Tauri 上下文里可用, 而
  // 浏览器探针(vite dev)里 `window.__TAURI_INTERNALS__` 不存在 —— 那里必须安静地不订阅,
  // 绝不能让一次 unhandled rejection 冒到控制台(这条 hook 是桌面端主路径)。
  // 方案 A: 同步弹窗点「允许」后放行远端合并。监听一个 DOM 事件即可，不需要再开
  // 一条 Tauri 事件通道 —— 弹窗与 useScanner 都在同一个 WebView 里。
  useEffect(() => {
    const onApproved = () => {
      syncApprovedUntilRef.current = Date.now() + SYNC_APPROVED_WINDOW_MS;
    };
    window.addEventListener(SYNC_APPROVED_EVENT, onApproved);
    return () => window.removeEventListener(SYNC_APPROVED_EVENT, onApproved);
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;
    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      const off = await listen<{ paths: string[] }>("decisions-changed", async (e) => {
        // ① 闸门: XMP 档位为 on, **或**电脑刚批准过一次手机同步(方案 A 的显式同意窗口)。
        // 后者让"手机点同步 → 电脑弹窗允许 → 星级出现在电脑上"成立, 而不要求用户
        // 先把全局 XMP 档位改成 on。
        const paths = e.payload?.paths ?? [];
        if (paths.length === 0) return;
        const approvedNow = () => Date.now() < syncApprovedUntilRef.current;
        if (xmpModeRef.current !== "on" && !approvedNow()) return;
        const remotes = await invoke<DecisionRead[]>("read_decisions", { filePaths: paths });
        if (remotes.length === 0) return;
        // 读盘是 await 的: 期间档位可能切到 off(或批准窗口刚好过期) ——
        // 与 loadFolder 的代次纪律同款, 整体丢弃(下次开文件夹会重新校准)。
        if (xmpModeRef.current !== "on" && !approvedNow()) return;
        // ② 键空间 + 未落盘保护。`read_decisions` 是**回声**语义(路径原样回传), 所以
        // remotes 的 path 就是事件里那些 `\\?\...`; 直接 merge 会写进一个谁也不会再读到
        // 的新键 —— 手机上打了分、电脑上界面还是旧的(用起来像 bug), 而且 localStorage
        // 里会为每张照片攒一个 `\\?\...` 重复键。映射方向必须是**事件 → 桌面键**,
        // 不能反过来把桌面键 canonicalize 去"对上"事件(那会让事件覆盖掉用户刚改、
        // 还没落盘的本地值: 桌面端的合并契约是"边车有值就覆盖本地", 见 src/xmp.ts 不变式 2)。
        // 见 src/xmp.ts::toDesktopKey / remapRemoteDecisions。
        const local = remapRemoteDecisions(remotes, isXmpPending);
        if (local.length === 0) return;
        const r = mergeRemoteRatings(ratingsRef.current, local);
        if (r.changed.length > 0) applyMergedRatings(r.map);
      });
      // 订阅是异步建好的: 组件在 await 期间卸载的话, 立刻退订而不是把监听器漏在事件总线上。
      if (alive) unlisten = off;
      else off();
    })().catch((err) => {
      console.error("decisions-changed:", err);
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [applyMergedRatings, isXmpPending]);

  /** Load EXIF on demand when user selects a photo */
  /** Pick destination folder */
  const pickDestDir = useCallback(async () => {
    const dir = await open({ directory: true, title: i18n.t("import.pickDestTitle") });
    if (dir) {
      setDestDir(dir as string);
      allowAssetDir(dir as string); // asset 协议按需放行目标目录
    }
    return dir;
  }, []);


  /** 精选导出: 选目标文件夹(与导入目标分开, 不互相覆盖选择) */
  const pickExportDest = useCallback(async (): Promise<string | null> => {
    const dir = await open({ directory: true, title: i18n.t("exportPicks.pickDest") });
    return (dir as string | null) ?? null;
  }, []);

  /** 精选导出: 后端复制(绝不覆盖/边车跟随), 返回统计给对话框展示 */
  const runExport = useCallback(
    async (paths: string[], destDir: string): Promise<ExportSummary> => {
      logInfo(`精选导出开始(前端): count=${paths.length} dest=${destDir}`);
      try {
        const summary = await invoke<ExportSummary>("export_picks", { filePaths: paths, destDir });
        logInfo(
          `精选导出完成(前端): exported=${summary.exported} skipped=${summary.skipped} failed=${summary.failed} elapsedMs=${summary.elapsedMs}`,
        );
        return summary;
      } catch (err) {
        logWarn(`精选导出失败(前端): ${describeError(err)}`);
        throw err;
      }
    },
    []
  );

  /**
   * Phase 7 · 「导入 LrC」= 先导入 + 再打开 LrC 的导入页面(页面上只有这批照片)。
   *
   * 与 `startImport` 的关系: **共用同一套进度/结果状态**(用户看到的手感一致),
   * 区别只有三点:
   *   1. 目标目录可能是"新建的子文件夹"(取决于目标文件夹是否为空);
   *   2. 目标为空时**不带文件夹模板** —— 直接落进目标根, 否则会多套一层日期目录,
   *      而 LrC 拿到的路径也会跟着变深(用户要的是"就在这个文件夹里");
   *   3. 导入完再调 send_to_lightroom。
   *
   * 失败一律只提示、不半途改动用户的数据: 导入失败就不启动 LrC(否则 LrC 会打开
   * 一个空/旧的目录, 用户会以为导入成功了)。
   */
  const importToLightroom = useCallback(async (keepPhase = false) => {
    if (lrcImportingRef.current) return;
    const paths = [...selectedPathsRef.current];
    if (paths.length === 0) return;

    lrcImportingRef.current = true;
    setLrcSending(true);
    try {
      // 1. 目标文件夹: 没选就让用户选(与"导入"按钮用的是同一个选择器)
      let dest = destDir;
      if (!dest) {
        const picked = await pickDestDir();
        dest = (picked as string | null) ?? null;
      }
      if (!dest) return; // 用户取消

      // 2. 目标为空 → 直接导进去; 非空 → 建带时间戳的子文件夹
      //    (is_dir_empty 失败时按"非空"处理: 宁可多一层子文件夹, 也不能把整目录暴露给 LrC)
      let destIsEmpty = false;
      try {
        destIsEmpty = await invoke<boolean>("is_dir_empty", { dirPath: dest });
      } catch (err) {
        console.error("is_dir_empty:", err);
      }
      const plan = planLrcImport(dest, destIsEmpty, new Date());

      // 3. 导入(原文件逐字节复制 + 双端 MD5, 与手动导入同一条实现)
      setLrcSent(null);
      setLrcPhase("importing");
      const summary = await runImport(paths, plan.destDir, plan.staged ? "" : scheme.folder, false);
      if (!summary) return; // runImport 内部已经提示过错误

      // 4. 一张都没进去(全跳过) → 别打开 LrC, 否则那里是空的
      if (summary.imported === 0) {
        notifyLrc("noNewPhotos", paths.length);
        return;
      }

      // 5. 交给 LrC(目录里此刻正好是这批)
      //    **必须冷启动**: LrC 已在运行时 Adobe 会忽略路径参数(实测 + FastRawViewer
      //    作者的说明), 此时不当作错误闪一下 toast 就算, 而是弹对话框让用户决定。
      //    启动 Lightroom 本身要几十秒(大目录库更久), 这里先切到"启动中"给用户反馈。
      setLrcPhase("launching");
      await invoke<string>("send_to_lightroom", { folderPath: plan.destDir });
      setLrcSent({ folder: plan.destDir, count: summary.imported, staged: plan.staged });
    } catch (err) {
      // Rust 侧返回的是闭集错误码字符串(xmp.rs 同款契约), 未知码由 lrcErrKey 兜底
      console.error("importToLightroom:", err);
      const code = lrcErrKey(String(err));
      if (code === "alreadyRunning") {
        // 不弹 toast: 这个状态需要用户做选择, 一句话提示装不下
        setLrcAlreadyRunning(true);
      } else {
        notifyLrc(String(err));
      }
    } finally {
      lrcImportingRef.current = false;
      setLrcSending(false);
      // keepPhase=true 表示调用方会自己收尾。forceCloseLightroomAndRetry 走这条路:
      // 它在 **await importToLightroom() 期间必须让 phase 保持 "launching"**,
      // 否则"正在启动 Lightroom/正在重新打开"的提示会被这里提前清掉(实测踩过)。
      if (!keepPhase) setLrcPhase("idle");
    }
  }, [destDir, scheme.folder, pickDestDir, runImport, notifyLrc]);

  /**
   * 用户在"Lightroom 已在运行"的对话框里选择「强制关闭 Lightroom 并继续」。
   *
   * 这是**唯一**会结束用户 Lightroom 进程的路径, 且只有用户明确点了才会走到 ——
   * 未保存的调整会丢, 这个决定必须由用户做。
   * 关掉之后立刻重跑整条链(导入会走 skipped, 很快) —— 只有冷启动时路径参数才生效。
   */
  const forceCloseLightroomAndRetry = useCallback(async () => {
    if (lrcImportingRef.current) return;
    lrcImportingRef.current = true;
    setLrcSending(true);
    setLrcPhase("launching"); // 关掉 + 重新打开, 同样要几十秒, 期间要让用户看到
    try {
      await invoke("force_close_lightroom");
      setLrcAlreadyRunning(false);
      // 交还给 importToLightroom: 两个闸门都放开, 并把 phase 的收尾权也交给它
      // (keepPhase=true), 由本函数的 finally 统一收回 idle。
      lrcImportingRef.current = false;
      setLrcSending(false);
      await importToLightroom(true);
      return;
    } catch (err) {
      console.error("force_close_lightroom:", err);
      notifyLrc(String(err));
    } finally {
      lrcImportingRef.current = false;
      setLrcSending(false);
      setLrcPhase("idle");
    }
  }, [importToLightroom, notifyLrc]);

  /** Stop ongoing analysis */
  const stopAnalysis = useCallback(() => {
    logInfo("分析停止(前端): 用户手动停止");
    setAnalyzing(false);
    invoke("stop_analysis"); // fire-and-forget
  }, []);

  /** AI analysis: blur + exposure + duplicates */
  const runAnalysis = useCallback(async (paths: string[]) => {
    if (paths.length === 0) return;
    logInfo(`分析开始(前端): count=${paths.length}`);
    const analysisStartedAt = performance.now();
    setAnalyzing(true);

    // Phase 4 · 增量合并(docs 4.4-B): 只丢掉**本次要分析的这些 path**的旧结果,
    // 其余照片的分析结果原样保留。
    // 旧写法 setAnalysis({}) 会让"勾 3 张只分析这 3 张"变成"把其余几百张的结果抹掉":
    // 徽标全消失、未分析计数跳到总数 —— 与"分析只作用于选区"直接冲突。
    // 用 analysisRef 而不是闭包里的 analysis: 后者在同一渲染周期内是旧值。
    const target = new Set(paths);
    const results: Record<string, AnalysisResult> = {};
    for (const [p, r] of Object.entries(analysisRef.current)) {
      if (!target.has(p)) results[p] = r;
    }
    commitAnalysis({ ...results });

    // Step 1: blur + exposure (streaming)
    const onProgress = new Channel<AnalysisResult>();
    onProgress.onmessage = (r: AnalysisResult) => {
      results[r.path] = r;
      commitAnalysis({ ...results });
    };
    let failure: string | null = null;
    await invoke("analyze_photos", { filePaths: paths, onProgress }).catch((err) => {
      console.error("analyze_photos:", err);
      failure = String(err);
    });

    // Step 2: duplicate detection
    // 注意(已有语义, 不改 Rust): 判重只在**本次传入的集合内**进行,
    // 所以选区分析时"重复"只在选区内成立、"最佳"也可能与全量结果不同。
    let merged = results;
    try {
      const dups = await invoke<AnalysisResult[]>("find_duplicates", { filePaths: paths });
      merged = mergeDuplicateResults(results, dups);
      commitAnalysis({ ...merged });
    } catch (err) {
      console.error("find_duplicates:", err);
      failure ??= String(err);
    }

    setAnalyzing(false);
    if (failure) {
      logWarn(`分析失败(前端): ${failure} elapsedMs=${Math.round(performance.now() - analysisStartedAt)}`);
    } else {
      const sum = summarizeAnalysis(merged, paths);
      logInfo(
        `分析完成(前端): received=${sum.received}/${sum.requested} blurry=${sum.blurry} duplicate=${sum.duplicate} clean=${sum.clean} elapsedMs=${Math.round(performance.now() - analysisStartedAt)}`,
      );
    }
    // 结束提示: 成功给汇总(全正常也要说), 失败给原因 —— 不能静默。
    analysisNoticeSeq.current += 1;
    setAnalysisNotice(
      failure
        ? { seq: analysisNoticeSeq.current, kind: "failed", reason: failure }
        : { seq: analysisNoticeSeq.current, kind: "done", summary: summarizeAnalysis(merged, paths) },
    );
  }, [commitAnalysis]);

  const loadExif = useCallback(async (photo: ScannedPhoto) => {
    if (photo.exif.cameraMake || photo.exif.dateTaken) return photo;
    try {
      const exif = await invoke<ScannedPhoto["exif"]>("get_exif", { filePath: photo.path });
      const enriched = { ...photo, exif };
      setPhotos((prev) => prev.map((p) => (p.path === photo.path ? enriched : p)));
      setSelectedPhoto((prev) => (prev?.path === photo.path ? enriched : prev));
      return enriched;
    } catch {
      return photo;
    }
  }, []);

  // 稳定版本(无 thumbnails 依赖): 每次调用都会查后端, 但后端有磁盘缓存,
  // 命中时立即返回, 不会重复解码; setThumbnails 幂等更新避免多余重渲染
  const loadThumbnail = useCallback(
    async (filePath: string, size = 300) => {
      try {
        const diskPath = await invoke<string>("get_thumbnail_path", { filePath, maxSize: size });
        const assetUrl = convertFileSrc(diskPath);
        if (!thumbnailsRef.current[filePath] || thumbnailsRef.current[filePath] === "__err__") { thumbnailsRef.current = { ...thumbnailsRef.current, [filePath]: assetUrl }; setThumbnails(thumbnailsRef.current); }
        return assetUrl;
      } catch {
        thumbnailsRef.current = { ...thumbnailsRef.current, [filePath]: "__err__" };
        setThumbnails(thumbnailsRef.current);
        return null;
      }
    },
    []
  );

  return {
    drives, selectedDrive, folderTree, activeFolder, photos,
    selectedPhoto, thumbnails, browsing, loadingFolder,
    detectDrives, browseDrive, loadFolder, loadThumbnail, loadExif, setSelectedPhoto,
    importing, importProgress, importDone, importError, importResult, importReport, setImportReport, destDir,
    // Phase 6 / 6.1: 导入历史(列表 + 总数 + 加载入口)。组件只读它, 不许自己 invoke。
    importHistory: { items: historyItems, total: historyTotal, loading: historyLoading, error: historyError, load: loadImportHistory },
    selectedPaths, handlePhotoClick, selectAll, selectVisiblePaths, clearSelection,
    // Phase 6 / 6.2: folderRule/fileRule 现在住在 scheme 里(名字 + 两个模板一起提交),
    // 导出名不变以免动 import-bar / advanced-options 的既有 props。
    folderRule: scheme.folder, fileRule: scheme.file, setFolderRule, setFileRule,
    // 命名方案面板要的一切(列表/当前名/错误/加载/选中/另存为) —— 一个对象传下去
    importScheme: {
      rules, name: scheme.name, error: schemeError,
      load: loadRules, pick: pickScheme, save: saveScheme,
    } satisfies ImportSchemeApi,
    customFolder, setCustomFolder, useCustomFolder, setUseCustomFolder,
    analyzing, analysis, analysisNotice, runAnalysis, stopAnalysis,
    ratings, setRating, ratingsPersistNotice, sortBy, setSortBy, starFilter, setStarFilter,
    flagFilter, setFlagFilter,
    sortDir, setSortDir,
    // Phase 2: canUndo/canRedo 已导出, 但当前 UI(帮助文案)只写静态说明, 暂未消费
    // —— 若要加"撤销"按钮/置灰状态, 直接用这两个布尔值即可(它们随栈变化重渲染)
    undo, redo, canUndo, canRedo, lastUndoPath,
    pickDestDir, startImport, pickExportDest, runExport, preloadFull, togglePreloadFull,
    autoAdvance, toggleAutoAdvance,
    // Phase 5: XMP 边车 —— 档位 / ask 弹窗 / 设置页状态行 / 一次性提示。
    // 队列、flush、探测都是内部实现, **不导出**(组件里不许直接 invoke write_decisions)
    xmpMode, setXmpMode, xmpAskPending, resolveXmpAsk, xmpStatus, xmpNotice,
    // Phase 7: Lightroom 衔接 —— 探测结果 / 发送模式 / 导入并交给 LrC / 提示。
    // probeLightroom 也导出: 用户可能在应用运行期间才装/开 LrC, 设置页给一个"重新检测"。
    lrcProbe, probeLightroom, lrcMode, setLrcMode,
    lrcSending, lrcSent, lrcNotice, importToLightroom,
    // Phase 7 · "Lightroom 已在运行"的处理: 弹窗标志 + 关闭它并重试
    lrcAlreadyRunning, setLrcAlreadyRunning, forceCloseLightroomAndRetry,
    // 这条链当前在哪一步(idle/importing/launching) —— UI 用它显示"正在启动 Lightroom…"
    lrcPhase,
  };
}
