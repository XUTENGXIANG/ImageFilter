// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes, formatDuration } from "../lib/format";
import type { ImportSummary } from "../types";

interface Props {
  /** null = 不显示; 导入结束后由 useScanner 填入, 用户关闭后清空 */
  report: ImportSummary | null;
  onClose: () => void;
  onOpenFolder: (dir: string) => void;
}

/**
 * 导入完成报告: 成功/改名/跳过/失败 + 总大小 + 耗时 + 目标文件夹 + 失败明细。
 * 数字全部来自 Rust 的 ImportSummary, 前端不自己算(与导入栏四行明细同口径)。
 */
export function ImportReportDialog({ report, onClose, onOpenFolder }: Props) {
  const { t } = useTranslation();
  return (
    <Dialog open={report !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="lg" className="w-[480px] max-h-[88vh] overflow-auto no-scrollbar">
        <DialogHeader>
          <DialogTitle>
            {report && report.failed > 0 ? t("report.titleWithFailures") : t("report.title")}
          </DialogTitle>
        </DialogHeader>
        {report && (
          <div className="space-y-1.5 text-sm py-1">
            <div className="text-brand-hover">{t("report.imported", { n: report.imported })}</div>
            {report.renamed > 0 && (
              <div className="text-warning">{t("report.renamed", { n: report.renamed })}</div>
            )}
            {report.skipped > 0 && (
              <div className="text-muted-foreground">{t("report.skipped", { n: report.skipped })}</div>
            )}
            {report.failed > 0 && (
              <div className="text-danger">{t("report.failed", { n: report.failed })}</div>
            )}
            <div className="text-muted-foreground text-xs pt-1">
              {t("report.totalSize", { size: formatBytes(report.totalBytes) })}
              {" · "}
              {t("report.elapsed", { time: formatDuration(report.elapsedMs) })}
            </div>
            <div className="pt-2">
              <div className="text-[11px] text-muted-foreground">{t("report.dest")}</div>
              <div className="text-xs truncate" title={report.destDir}>{report.destDir}</div>
            </div>
            {report.failures.length > 0 && (
              <div className="pt-2">
                <div className="text-[11px] text-muted-foreground mb-1">{t("report.failuresTitle")}</div>
                <div className="space-y-1 max-h-40 overflow-auto no-scrollbar">
                  {report.failures.map((f, i) => (
                    <div key={`${i}-${f.fileName}`} className="text-xs truncate" title={`${f.fileName} — ${f.reason}`}>
                      <span className="text-danger">{f.fileName}</span>
                      <span className="text-muted-foreground"> — {f.reason}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          {report && (
            <button
              onClick={() => onOpenFolder(report.destDir)}
              className="text-xs px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
            >
              {t("report.openDest")}
            </button>
          )}
          <button
            onClick={onClose}
            className="text-xs px-3 py-1.5 rounded-lg bg-brand-solid hover:bg-brand-solid-hover text-on-brand-solid font-medium"
          >
            {t("report.close")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
