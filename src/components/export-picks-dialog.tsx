// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select } from "./ui/select";
import { LABEL_BG, LABEL_ORDER, type Label } from "../labels";
import { pickPaths, type PickCriteria } from "../picks";
import { formatBytes, formatDuration } from "../lib/format";
import type { ExportSummary, ScannedPhoto } from "../types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前文件夹的照片(精选范围 = 当前文件夹, 与界面所见一致) */
  photos: ScannedPhoto[];
  ratings: Record<string, number>;
  labels: Record<string, Label>;
  onPickDest: () => Promise<string | null>;
  onExport: (paths: string[], destDir: string) => Promise<ExportSummary>;
  onOpenFolder: (dir: string) => void;
}

/**
 * 精选导出: 选条件(星级≥N 和/或色标, 交集) → 显示符合张数 → 选文件夹 → 导出。
 * 复制语义在后端 export_picks: 只复制不移动、重名绝不覆盖、边车跟随。
 */
export function ExportPicksDialog({
  open, onOpenChange, photos, ratings, labels, onPickDest, onExport, onOpenFolder,
}: Props) {
  const { t } = useTranslation();
  const [minStars, setMinStars] = useState(3);
  const [pickedLabels, setPickedLabels] = useState<Label[]>([]);
  const [destDir, setDestDir] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const criteria: PickCriteria = { minStars, labels: pickedLabels };
  const matched = useMemo(
    () => pickPaths(photos, ratings, labels, criteria),
    // criteria 每次渲染是新对象, 依赖拆到字段上
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [photos, ratings, labels, minStars, pickedLabels],
  );

  const toggleLabel = (l: Label) =>
    setPickedLabels((prev) => (prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l]));

  const start = async () => {
    if (!destDir || matched.length === 0 || exporting) return;
    setExporting(true);
    setError(null);
    try {
      setResult(await onExport(matched, destDir));
    } catch (err) {
      setError(String(err));
    } finally {
      setExporting(false);
    }
  };

  const close = () => {
    if (exporting) return;
    setResult(null);
    setError(null);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="w-[480px] max-w-[480px] sm:max-w-[480px] max-h-[88vh] overflow-auto no-scrollbar">
        <DialogHeader>
          <DialogTitle>{result ? t("exportPicks.doneTitle") : t("exportPicks.title")}</DialogTitle>
          {!result && <DialogDescription>{t("exportPicks.desc")}</DialogDescription>}
        </DialogHeader>

        {!result ? (
          <div className="space-y-3 py-1 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground text-xs w-[76px] shrink-0">{t("exportPicks.minStars")}</span>
              <Select
                value={minStars}
                onValueChange={(v) => setMinStars(v)}
                ariaLabel={t("exportPicks.minStars")}
                options={[
                  { value: 0, label: t("exportPicks.anyStars") },
                  ...[1, 2, 3, 4, 5].map((s) => ({ value: s, label: `≥${s}★` })),
                ]}
                className="bg-zinc-800 text-xs text-zinc-300 border-zinc-700 px-1.5"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground text-xs w-[76px] shrink-0">{t("exportPicks.labels")}</span>
              {LABEL_ORDER.map((l) => (
                <button
                  key={l}
                  onClick={() => toggleLabel(l)}
                  title={t(`label.${l}`)}
                  className={`w-5 h-5 rounded-full border ${
                    pickedLabels.includes(l)
                      ? "ring-2 ring-white/70 border-white/70"
                      : "border-white/20 opacity-60 hover:opacity-100"
                  } ${LABEL_BG[l]}`}
                />
              ))}
              {pickedLabels.length === 0 && (
                <span className="text-[11px] text-muted-foreground">{t("exportPicks.anyLabels")}</span>
              )}
            </div>
            <div className={matched.length > 0 ? "text-brand-hover text-xs" : "text-muted-foreground text-xs"}>
              {matched.length > 0
                ? t("exportPicks.matched", { n: matched.length })
                : t("exportPicks.noneMatched")}
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={async () => {
                  const dir = await onPickDest();
                  if (dir) setDestDir(dir);
                }}
                className="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 shrink-0"
              >
                {t("exportPicks.pickDest")}
              </button>
              {destDir && (
                <span className="text-xs text-muted-foreground truncate" title={destDir}>
                  {t("exportPicks.dest", { dir: destDir })}
                </span>
              )}
            </div>
            {error && <div className="text-xs text-red-400">{t("exportPicks.error", { msg: error })}</div>}
          </div>
        ) : (
          <div className="space-y-1.5 text-sm py-1">
            <div className="text-brand-hover">{t("exportPicks.done", { n: result.exported })}</div>
            {result.renamed > 0 && (
              <div className="text-amber-400">{t("exportPicks.renamed", { n: result.renamed })}</div>
            )}
            {result.skipped > 0 && (
              <div className="text-muted-foreground">{t("exportPicks.skipped", { n: result.skipped })}</div>
            )}
            {result.sidecars > 0 && (
              <div className="text-muted-foreground">{t("exportPicks.sidecars", { n: result.sidecars })}</div>
            )}
            {result.failed > 0 && (
              <div className="text-red-400">{t("exportPicks.failed", { n: result.failed })}</div>
            )}
            <div className="text-muted-foreground text-xs pt-1">
              {t("exportPicks.totalSize", { size: formatBytes(result.totalBytes) })}
              {" · "}
              {t("exportPicks.elapsed", { time: formatDuration(result.elapsedMs) })}
            </div>
            {result.failures.length > 0 && (
              <div className="space-y-1 max-h-32 overflow-auto no-scrollbar pt-1">
                {result.failures.map((f, i) => (
                  <div key={`${i}-${f.fileName}`} className="text-xs">
                    <span className="text-red-400">{f.fileName}</span>
                    <span className="text-muted-foreground"> — {f.reason}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {result ? (
            <>
              <button
                onClick={() => onOpenFolder(result.destDir)}
                className="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
              >
                {t("exportPicks.openDest")}
              </button>
              <button
                onClick={close}
                className="text-xs px-3 py-1.5 rounded bg-brand-solid hover:bg-brand-solid-hover text-on-brand-solid font-medium"
              >
                {t("exportPicks.close")}
              </button>
            </>
          ) : (
            <>
              <button
                onClick={close}
                className="text-xs px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
              >
                {t("exportPicks.close")}
              </button>
              <button
                disabled={!destDir || matched.length === 0 || exporting}
                onClick={start}
                className="text-xs px-3 py-1.5 rounded bg-brand-solid hover:bg-brand-solid-hover disabled:bg-zinc-700 disabled:text-zinc-500 text-on-brand-solid font-medium"
              >
                {exporting ? t("exportPicks.exporting") : t("exportPicks.start", { n: matched.length })}
              </button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
