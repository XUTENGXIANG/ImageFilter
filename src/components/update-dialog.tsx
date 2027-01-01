// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 后台更新: 启动时静默检查, 有新版直接后台下载, 不弹窗打扰;
// 下载中只在右下角显示一个可关闭的小进度条(关掉只是隐藏, 下载继续);
// 下载完成后才弹窗提示重启安装, 弹窗可关(以后再说 / X / Esc)。
// 检查或下载失败一律静默, 只写日志; 手动检查入口在设置面板。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Close } from "@icon-park/react";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "./ui/dialog";
import { Button } from "./ui/button";
import {
  checkAutoUpdate, downloadUpdate, installDownloadedUpdate, type Update,
} from "../auto-update";

type Phase =
  | { kind: "idle" }
  | { kind: "downloading"; version: string; percent: number | null; hidden: boolean }
  | { kind: "ready"; update: Update }
  | { kind: "installing" }
  | { kind: "failed" };

export function UpdateDialogHost() {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const checked = useRef(false);
  // 下载进度回调里读最新 phase, 避免闭包拿到旧的 hidden 状态把已隐藏的进度条又顶出来
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // 延迟几秒再查, 不和启动扫描抢资源; 失败静默
    const timer = setTimeout(() => {
      checkAutoUpdate()
        .then(async (update) => {
          if (!update) return;
          // 后台静默下载: 不等用户确认, 下载完再提示重启
          setPhase({ kind: "downloading", version: update.version, percent: null, hidden: false });
          try {
            await downloadUpdate(update, (percent) => {
              const cur = phaseRef.current;
              if (cur.kind === "downloading") setPhase({ ...cur, percent });
            });
            setPhase({ kind: "ready", update });
          } catch {
            // 下载失败静默收起, 下次启动再试; 不弹窗打扰
            setPhase({ kind: "idle" });
          }
        })
        .catch(() => { /* 静默: 无网或 latest.json 尚不存在 */ });
    }, 4000);
    return () => clearTimeout(timer);
  }, []);

  const dialogOpen = phase.kind === "ready" || phase.kind === "installing" || phase.kind === "failed";

  const onRestartInstall = async () => {
    if (phase.kind !== "ready") return;
    const update = phase.update;
    setPhase({ kind: "installing" });
    try {
      await installDownloadedUpdate(update);
    } catch {
      setPhase({ kind: "failed" });
    }
  };

  return (
    <>
      {phase.kind === "downloading" && !phase.hidden && (
        <div
          className="fixed right-4 bottom-4 z-50 w-[280px] rounded-2xl border border-white/10 bg-zinc-900/90 p-3 shadow-lg shadow-black/40 backdrop-blur-sm"
          role="status"
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">
              {phase.percent === null
                ? t("update.backgroundDownloading", { v: phase.version })
                : t("update.backgroundDownloadingPct", { v: phase.version, n: phase.percent })}
            </span>
            <button
              type="button"
              aria-label={t("update.hide")}
              title={t("update.hide")}
              className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
              onClick={() =>
                setPhase((cur) => (cur.kind === "downloading" ? { ...cur, hidden: true } : cur))}
            >
              <Close size={14} />
            </button>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width] duration-300"
              style={{ width: phase.percent === null ? "30%" : `${phase.percent}%` }}
            />
          </div>
        </div>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={(o) => { if (!o && phase.kind !== "installing") setPhase({ kind: "idle" }); }}
      >
        <DialogContent size="lg" className="w-[460px]">
          <DialogHeader>
            <DialogTitle>
              {phase.kind === "ready"
                ? t("update.readyTitle", { v: phase.update.version })
                : t("update.titleGeneric")}
            </DialogTitle>
            <DialogDescription>
              {phase.kind === "ready" &&
                (phase.update.body?.trim() || t("update.readyBody"))}
              {phase.kind === "installing" && t("update.installing")}
              {phase.kind === "failed" && t("update.installFailed")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {phase.kind === "ready" && (
              <>
                <Button variant="ghost" onClick={() => setPhase({ kind: "idle" })}>
                  {t("update.later")}
                </Button>
                <Button onClick={onRestartInstall}>{t("update.restartInstall")}</Button>
              </>
            )}
            {phase.kind === "failed" && (
              <Button onClick={() => setPhase({ kind: "idle" })}>{t("update.close")}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
