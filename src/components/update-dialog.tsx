// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 启动时静默检查更新, 有新版才弹窗。检查失败(无网/latest.json 不存在)
// 一律静默, 不打扰用户; 手动检查入口在设置面板。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "./ui/dialog";
import { Button } from "./ui/button";
import { checkAutoUpdate, installUpdate, type Update } from "../auto-update";

type Phase =
  | { kind: "idle" }
  | { kind: "prompt"; update: Update }
  | { kind: "installing"; percent: number | null }
  | { kind: "failed" };

export function UpdateDialogHost() {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // 延迟几秒再查, 不和启动扫描抢资源; 失败静默
    const timer = setTimeout(() => {
      checkAutoUpdate()
        .then((update) => {
          if (update) setPhase({ kind: "prompt", update });
        })
        .catch(() => { /* 静默: 无网或 latest.json 尚不存在 */ });
    }, 4000);
    return () => clearTimeout(timer);
  }, []);

  const open = phase.kind !== "idle";

  const onInstall = async () => {
    if (phase.kind !== "prompt") return;
    const update = phase.update;
    setPhase({ kind: "installing", percent: null });
    try {
      await installUpdate(update, (percent) =>
        setPhase({ kind: "installing", percent }));
    } catch {
      setPhase({ kind: "failed" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && phase.kind !== "installing") setPhase({ kind: "idle" }); }}>
      <DialogContent size="lg" className="w-[460px]">
        <DialogHeader>
          <DialogTitle>
            {phase.kind === "prompt"
              ? t("update.title", { v: phase.update.version })
              : t("update.titleGeneric")}
          </DialogTitle>
          <DialogDescription>
            {phase.kind === "prompt" && (phase.update.body?.trim() || t("update.noNotes"))}
            {phase.kind === "installing" &&
              (phase.percent === null
                ? t("update.downloading")
                : t("update.downloadingPct", { n: phase.percent }))}
            {phase.kind === "failed" && t("update.installFailed")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {phase.kind === "prompt" && (
            <>
              <Button variant="ghost" onClick={() => setPhase({ kind: "idle" })}>
                {t("update.later")}
              </Button>
              <Button onClick={onInstall}>{t("update.installNow")}</Button>
            </>
          )}
          {phase.kind === "failed" && (
            <Button onClick={() => setPhase({ kind: "idle" })}>{t("update.close")}</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
