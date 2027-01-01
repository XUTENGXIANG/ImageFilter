// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
/** 主题偏好三档: 深色 / 浅色 / 跟随系统(2027-01-01 用户定)。
 *  新用户默认浅色(白色); 已存偏好的老用户原样保留, 不强改。 */
export type ThemePref = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

export const DEFAULT_THEME_PREF: ThemePref = "light";

/** 存量值校验: 合法三档原样保留, 其余(没存过/坏值)落新默认浅色。 */
export function normalizeThemePref(raw: string | null | undefined): ThemePref {
  return raw === "dark" || raw === "light" || raw === "system" ? raw : DEFAULT_THEME_PREF;
}

/** 偏好 + 系统当前深浅 → 实际生效主题。 */
export function resolveTheme(pref: ThemePref, systemDark: boolean): ResolvedTheme {
  if (pref === "system") return systemDark ? "dark" : "light";
  return pref;
}
