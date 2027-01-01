// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useTranslation } from "react-i18next";
import { Step } from "./step";
import { SHORTCUT_GROUPS } from "../shortcuts";

/** 四步使用引导（欢迎页与帮助对话框共用） */
export function HelpSteps() {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <Step num="1" title={t("help.step1Title")} desc={t("help.step1Desc")} />
      <Step num="2" title={t("help.step2Title")} desc={t("help.step2Desc")} />
      <Step num="3" title={t("help.step3Title")} desc={t("help.step3Desc")} />
      <Step num="4" title={t("help.step4Title")} desc={t("help.step4Desc")} />
    </div>
  );
}

/** 键盘快捷键列表 — compact 为欢迎页单行排版, 默认两列网格 */
export function ShortcutList({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const kbd = "px-1 py-px bg-zinc-800 border border-hairline rounded text-zinc-300 font-medium";
  const kbdGrid = "inline-block min-w-[52px] text-center px-1 py-px bg-zinc-800 border border-hairline rounded text-zinc-300 font-medium";
  const items: { kbd: string; label: string }[] = [
    { kbd: "J", label: t("help.keep") },
    { kbd: "X", label: t("help.trash") },
    { kbd: "1-5", label: t("help.star") },
    { kbd: "J/X/1-5", label: t("help.autoAdvance") },
    { kbd: "R", label: t("help.rotate") },
    { kbd: "←→", label: t("help.nav") },
    { kbd: "0", label: t("help.reset") },
    { kbd: "Z", label: t("help.actual") },
    { kbd: t("help.undo"), label: t("help.undoDesc") },
    { kbd: t("help.space"), label: t("help.select") },
    { kbd: t("help.ctrlClick"), label: t("help.multi") },
    { kbd: t("help.shiftClick"), label: t("help.range") },
  ];
  if (compact) {
    return (
      <div className="pt-4 border-t border-divider text-left text-[10px] text-muted-foreground space-y-1">
        <p>
          <kbd className={kbd}>J</kbd> {t("help.keep")}{" "}
          <kbd className={kbd}>X</kbd> {t("help.trash")}{" "}
          <kbd className={kbd}>1-5</kbd> {t("help.star")}{" "}
          <kbd className={kbd}>Z</kbd> {t("help.actual")}
        </p>
        <p>
          <kbd className={kbd}>J/X/1-5</kbd> {t("help.autoAdvance")}
        </p>
        <p>
          <kbd className={kbd}>{t("help.ctrlClick")}</kbd> {t("help.multi")}{" "}
          <kbd className={kbd}>{t("help.shiftClick")}</kbd> {t("help.range")}
        </p>
        <p>
          <kbd className={kbd}>{t("help.undo")}</kbd> {t("help.undoDesc")}
        </p>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {items.map((it) => (
        <span key={it.kbd}>
          <kbd className={kbdGrid}>{it.kbd}</kbd> {it.label}
        </span>
      ))}
    </div>
  );
}

/**
 * 合并后的完整使用说明(2027-01-01 用户定: 多个说明面合一):
 * 四步引导 + 快捷键全表(shortcuts.ts 数据源) + 右键菜单说明。
 * 唯一入口是设置 → 使用说明; ?/F1 打开设置并定位到该分类。
 * 欢迎页空状态仍用上面的 HelpSteps/ShortcutList(compact) 做简版引导。
 */
export function HelpGuide() {
  const { t } = useTranslation();
  return (
    <div className="space-y-4 py-1 text-sm">
      <HelpSteps />
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-foreground mb-2">{t("help.shortcuts")}</p>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4">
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
      </div>
      <div className="border-t border-border pt-3">
        <p className="text-xs font-medium text-foreground mb-2">{t("help.contextMenu")}</p>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          <span>{t("help.ctxPhoto")}</span>
          <span>{t("help.ctxEmpty")}</span>
          <span>{t("help.ctxDevice")}</span>
          <span>{t("help.ctxFolder")}</span>
        </div>
      </div>
    </div>
  );
}
