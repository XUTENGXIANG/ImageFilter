// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useTranslation } from "react-i18next";
import { HelpSteps, ShortcutList } from "./help-content";

export function WelcomeGuide() {
  const { t } = useTranslation();
  return (
    <div className="max-w-md text-center space-y-6 p-8">
      <h1 className="text-2xl font-semibold text-zinc-100 tracking-[-0.02em]">ImageFilter</h1>
      <p className="text-[13px] leading-relaxed text-zinc-400">{t("welcome.subtitle")}</p>
      <div className="space-y-3 text-left">
        <HelpSteps />
      </div>
      <ShortcutList compact />
    </div>
  );
}
