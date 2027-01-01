// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { animateSpring, type SpringHandle } from "../motion/spring";
import { materializeElement } from "../motion/dom";
import { useTranslation } from "react-i18next";
import { Check, Close, FolderOpen, More, Right } from "@icon-park/react";
import { AdvancedOptions } from "./advanced-options";
import { CollapsibleBar } from "./collapsible-bar";
import { ImportHistoryDialog } from "./import-history-dialog";
import { Tip } from "./tip";
import type { ImportProgress, ImportSummary, LightroomProbe } from "../types";
import type { ImportHistoryApi } from "../import-history";
import type { ImportSchemeApi } from "../import-rules";
import type { LrcPhase, LrcSentInfo } from "../lightroom";

interface Props {
  destDir: string | null;
  folderRule: string;
  fileRule: string;
  setFolderRule: (v: string) => void;
  setFileRule: (v: string) => void;
  customFolder: string;
  setCustomFolder: (v: string) => void;
  useCustomFolder: boolean;
  setUseCustomFolder: (v: boolean) => void;
  importing: boolean;
  importProgress: ImportProgress[];
  importDone: number;
  importError: string | null;
  /** Phase 6 / 6.3: 导入结果统计(契约: ImportSummary —— 直接显示, 前端不再自己算) */
  importResult: ImportSummary | null;
  /** Phase 6 / 6.1: 导入历史(列表 + 总数 + 加载入口), 由 useScanner 组装 */
  history: ImportHistoryApi;
  /** Phase 6 / 6.2: 命名方案(方案下拉 + 另存为) */
  scheme: ImportSchemeApi;
  selectedCount: number;
  /** Phase 7: LrC 探测结果。found=false 时整个「导入到 LrC」入口隐藏 */
  lrcProbe: LightroomProbe | null;
  lrcSending: boolean;
  /** 这条链走到哪一步 —— 决定显示"正在导入…"还是"正在启动 Lightroom…" */
  lrcPhase: LrcPhase;
  /** 上一次成功发送的信息(含"还有 N 个文件夹没发"的实话) */
  lrcSent: LrcSentInfo | null;
  onSendToLightroom: () => void;
  onPickDestDir: () => void;
  onOpenFolder: (dir: string) => void;
  onImport: () => void;
  expanded: boolean;
  onToggle: () => void;
}

export function ImportBar({
  destDir,
  folderRule,
  fileRule,
  setFolderRule,
  setFileRule,
  customFolder,
  setCustomFolder,
  useCustomFolder,
  setUseCustomFolder,
  importing,
  importProgress,
  importDone,
  importError,
  importResult,
  history,
  scheme,
  selectedCount,
  lrcProbe,
  lrcSending,
  lrcPhase,
  lrcSent,
  onSendToLightroom,
  onPickDestDir,
  onOpenFolder,
  onImport,
  expanded,
  onToggle,
}: Props) {
  const { t } = useTranslation();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // 确定性进度细条: 分母在导入开始那一刻冻结(selectedCount 之后可能
  // 被用户改动, 分母漂移会让进度条倒退)。scaleX 弹簧平滑, 只写 transform。
  const progressBarRef = useRef<HTMLDivElement>(null);
  const progressHandleRef = useRef<SpringHandle | null>(null);
  const progressPresentRef = useRef(0);
  const frozenTotalRef = useRef(0);
  const wasImportingRef = useRef(false);
  useEffect(() => {
    if (importing && !wasImportingRef.current) {
      frozenTotalRef.current = Math.max(1, selectedCount);
      progressPresentRef.current = 0;
    }
    wasImportingRef.current = importing;
    const bar = progressBarRef.current;
    if (!bar) return;
    const target = importing
      ? Math.min(1, importDone / Math.max(1, frozenTotalRef.current))
      : 0;
    const prev = progressHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    progressHandleRef.current = animateSpring({
      from: [progressPresentRef.current],
      to: [target],
      config: "gentle",
      velocity,
      restEps: 0.001,
      onUpdate: ([v]) => {
        progressPresentRef.current = v;
        bar.style.transform = `scaleX(${Math.min(1, Math.max(0, v))})`;
        bar.style.opacity = importing || v > 0.001 ? "1" : "0";
      },
    });
  }, [importing, importDone, selectedCount]);
  useEffect(() => () => progressHandleRef.current?.stop(), []);

  return (
    <CollapsibleBar align="bottom" expanded={expanded} onToggle={onToggle}>
      <div className="flex flex-wrap items-center gap-2 px-4 py-1.5">
        <button
          onClick={onPickDestDir}
          title={destDir ?? undefined}
          className="text-[10px] leading-4 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-400 truncate min-w-0 max-w-[180px]"
        >
          {destDir ? `...${destDir.slice(-25)}` : t("import.pickDest")}
        </button>
        {destDir && (
          <Tip label={t("import.openFolder")}>
          <button
            onClick={() => onOpenFolder(destDir)}
            className="inline-flex items-center justify-center min-w-6 min-h-6 px-1.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-muted-foreground"
          >
            <FolderOpen theme="outline" size={14} strokeWidth={4} />
          </button>
          </Tip>
        )}
        <AdvancedOptions part="trigger" folderRule={folderRule}
          fileRule={fileRule}
          setFolderRule={setFolderRule}
          setFileRule={setFileRule}
          customFolder={customFolder}
          setCustomFolder={setCustomFolder}
          useCustomFolder={useCustomFolder}
          setUseCustomFolder={setUseCustomFolder}
          scheme={scheme}
          open={advancedOpen}
          onOpenChange={setAdvancedOpen} />
        <div className="flex-1" />
        {/* Phase 7 · 一键「导入到 LrC」。
            语义是"**先导入**这批选中的照片, 再打开 Lightroom 的导入页面"——
            页面上只有这一批, 用户在 LrC 里点一次导入即可。所以必须**先勾选**:
            没有选区就没有要导入的东西。LrC 未安装时整块隐藏。 */}
        {lrcProbe?.found && (
          <Tip label={t("lrc.sendTip")}>
          <button
            disabled={lrcSending || selectedCount === 0}
            onClick={onSendToLightroom}
            className="text-[10px] leading-4 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-info disabled:bg-zinc-800/50 disabled:text-muted-foreground shrink-0"
          >
            {lrcSending ? t("lrc.sending") : t("lrc.send")}
          </button>
          </Tip>
        )}
        {/* 导入历史: 任务态入口, 贴着导入动作(不进设置对话框 —— 见 import-history-dialog.tsx 注释) */}
        <button
          onClick={() => setHistoryOpen(true)}
          className="text-[10px] leading-4 px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-muted-foreground shrink-0"
        >
          {t("import.history")}
        </button>
        <span className="text-[10px] text-muted-foreground">
          {!destDir ? t("import.needDest") :
           selectedCount === 0 ? t("import.needSelect") :
           importing ? t("import.importing") : ""}
        </span>
        {/* Phase 7 · 「导入到 LrC」这条链的即时反馈。
            导入与启动 Lightroom 各自可能要几十秒(大目录库更久), 这段黑屏期必须说话:
            否则用户以为按钮没反应, 会去重复点。用天蓝色与"导入中"的灰字区分开 ——
            这两件事的等待时间差一个数量级, 混成一句会让人以为卡住了。 */}
        {lrcPhase !== "idle" && (
          <span className="text-[10px] text-info animate-pulse shrink-0">
            {lrcPhase === "launching" ? t("lrc.startingLightroom") : t("lrc.importingPhotos")}
          </span>
        )}
        <button
          disabled={!destDir || selectedCount === 0 || importing}
          onClick={onImport}
          className="text-[10px] leading-4 px-3 py-1 rounded-lg bg-brand-solid hover:bg-brand-solid-hover disabled:bg-zinc-700 disabled:text-muted-foreground text-on-brand-solid font-medium focus-ring"
        >
          {importing
            ? t("import.importingCount", { done: importDone, total: selectedCount })
            : t("import.importCount", { n: selectedCount })}
        </button>
      </div>
      {/* 导入进度细条(scaleX 弹簧, 分母冻结见上) */}
      <div className={`mx-4 h-0.5 rounded-full bg-zinc-800 overflow-hidden transition-opacity duration-300 ${importing ? "opacity-100" : "opacity-0"}`} aria-hidden="true">
        <div
          ref={progressBarRef}
          className="h-full w-full origin-left rounded-full bg-brand"
          style={{ transform: "scaleX(0)", opacity: 0 }}
        />
      </div>
      {importError && (
        <div className="px-4 pb-1 text-[10px] text-danger">{t("import.error", { msg: importError })}</div>
      )}
      {/* Phase 7 · 导入后交给 LrC 的结果。
          说的其实是两件事: ①真的导入了几张(数字来自 Rust 的 ImportSummary);
          ②交给 LrC 的是哪个文件夹 —— 若目标文件夹非空, 那是一个新建的子文件夹,
          用户导完要去那里挪文件, 不说清楚等于活干了一半。 */}
      {lrcSent && (
        <div className="px-4 pb-1 text-[10px] text-info">
          {t("lrc.sent", { n: lrcSent.count, dir: lrcSent.folder })}
          {lrcSent.staged && (
            <span className="text-warning">{t("lrc.sentStaged")}</span>
          )}
        </div>
      )}
      {importResult && (
        <div className="px-4 pb-1 text-[10px] space-y-0.5">
          {/* 四行明细(Phase 6 / 6.3): 成功 / 改名 ⊂ 成功 / 跳过 / 失败。
              数字全部来自 Rust 的 ImportSummary —— 前端不许再做 paths.length - count
              那种算术(它会把"跳过"算成"失败")。为 0 的行不显示, 老路径观感不变。 */}
          <div className="text-brand-hover">{t("import.doneOk", { n: importResult.imported })}</div>
          {importResult.renamed > 0 && (
            <div className="text-warning">{t("import.doneRenamed", { n: importResult.renamed })}</div>
          )}
          {importResult.skipped > 0 && (
            <div className="text-muted-foreground">{t("import.doneSkipped", { n: importResult.skipped })}</div>
          )}
          {importResult.failed > 0 && (
            <div className="text-danger">{t("import.doneFail", { n: importResult.failed })}</div>
          )}
        </div>
      )}
      <ImportHistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        history={history}
        onOpenFolder={onOpenFolder}
      />
      <AdvancedOptions part="panel" folderRule={folderRule}
          fileRule={fileRule}
          setFolderRule={setFolderRule}
          setFileRule={setFileRule}
          customFolder={customFolder}
          setCustomFolder={setCustomFolder}
          useCustomFolder={useCustomFolder}
          setUseCustomFolder={setUseCustomFolder}
          scheme={scheme}
          open={advancedOpen}
          onOpenChange={setAdvancedOpen} />
      {importing && importProgress.length > 0 && (
        <div className="px-4 pb-1.5 max-h-16 overflow-auto no-scrollbar">
          {importProgress.slice(-4).map((p) => (
            <div
              key={p.fileName}
              ref={(el) => {
                // ref 回调每次渲染都跑: 用 dataset 标记只入场一次
                if (el && !el.dataset.entered) {
                  el.dataset.entered = "1";
                  materializeElement(el, 0.96);
                }
              }}
              className="text-[9px] text-muted-foreground flex gap-1.5"
            >
              <span className={
                p.status === "error" ? "text-danger" :
                p.status === "done" ? "text-brand-hover" :
                p.status === "renamed" ? "text-warning" :
                p.status === "verifying" ? "text-info" :
                p.status === "skipped" ? "text-muted-foreground" : "text-muted-foreground"
              }>
                {p.status === "done" ? <Check theme="outline" size={12} strokeWidth={4} /> :
                 p.status === "error" ? <Close theme="outline" size={12} strokeWidth={4} /> :
                 p.status === "skipped" ? <Right theme="outline" size={12} strokeWidth={4} /> :
                 <More theme="outline" size={12} strokeWidth={4} />}
              </span>
              <span className="truncate flex-1 min-w-0" title={p.fileName}>{p.fileName}</span>
              <span className="flex-shrink-0 max-w-[40%] truncate" title={p.message}>{p.message}</span>
            </div>
          ))}
        </div>
      )}
    </CollapsibleBar>
  );
}
