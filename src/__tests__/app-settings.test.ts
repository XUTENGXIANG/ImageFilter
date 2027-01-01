// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { DEFAULT_KEYMAP, exportBackup, importBackup, keyConflict } from "../app-settings";
describe("keyConflict", () => {
  it("撞键检出, 自身不算", () => {
    expect(keyConflict(DEFAULT_KEYMAP, "prev", "ArrowRight")).toBe("next");
    expect(keyConflict(DEFAULT_KEYMAP, "prev", "ArrowLeft")).toBeNull();
    expect(keyConflict(DEFAULT_KEYMAP, "zoom", "Z")).toBeNull();
  });
});
describe("backup", () => {
  const store = new Map<string,string>();
  // @ts-expect-error 测试环境无 localStorage, 注入最小实现
  globalThis.localStorage = {
    get length() { return store.size; },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  it("导出只含 imagefilter- 键, 导入校验 app 标记", () => {
    localStorage.setItem("imagefilter-ratings", '{"a":5}');
    localStorage.setItem("other", "x");
    const json = exportBackup();
    expect(json).toContain("imagefilter-ratings");
    expect(json).not.toContain('"other"');
    expect(importBackup(json)).toBeGreaterThan(0);
    expect(() => importBackup('{"app":"x","data":{}}')).toThrow();
  });
});
