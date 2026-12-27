// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useTranslation } from "react-i18next";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { SHORTCUT_GROUPS } from "../shortcuts";

/**
 * 快捷键速查(? / F1 开关, Esc / 点外面关闭)。
 * 数据来自 src/shortcuts.ts —— 只列代码里真实存在的快捷键, 分组展示。
 * 开关的键盘监听在 App(捕获阶段, 保证查看器打开时 Esc 先关速查而不是关查看器)。
 */
export function ShortcutSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[560px] max-w-[560px] sm:max-w-[560px] max-h-[88vh] overflow-auto no-scrollbar">
        <DialogHeader>
          <DialogTitle>{t("shortcuts.title")}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 py-1">
          {SHORTCUT_GROUPS.map((g) => (
            <div key={g.titleKey}>
              <p className="text-xs font-medium text-foreground mb-1.5">{t(g.titleKey)}</p>
              <div className="space-y-1">
                {g.items.map((it) => (
                  <div key={`${it.kbd}-${it.labelKey}`} className="flex items-baseline gap-2 text-xs text-muted-foreground">
                    <kbd className="px-1.5 py-0.5 bg-zinc-800 rounded text-zinc-300 shrink-0 min-w-[52px] text-center">
                      {it.kbd}
                    </kbd>
                    <span>{t(it.labelKey)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
