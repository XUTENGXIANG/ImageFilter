// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { normalizeThemePref, resolveTheme } from "../theme";

describe("theme pref", () => {
  it("新用户默认浅色, 老用户已存偏好不强改", () => {
    expect(normalizeThemePref(null)).toBe("light");
    expect(normalizeThemePref(undefined)).toBe("light");
    expect(normalizeThemePref("dark")).toBe("dark");
    expect(normalizeThemePref("light")).toBe("light");
    expect(normalizeThemePref("system")).toBe("system");
    expect(normalizeThemePref("garbage")).toBe("light");
  });
  it("跟随系统按系统深浅解析, 显式档不受系统影响", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
  });
});
