// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { applyAccessibility, DEFAULT_KEYMAP, exportBackup, importBackup, keyConflict } from "../app-settings";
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
    removeItem: (k: string) => { store.delete(k); },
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

describe("界面缩放已去掉", () => {
  it("旧存值被清、zoom 恢复 100%, 备份不带该键", () => {
    localStorage.setItem("imagefilter-ui-scale", "125");
    const classes = new Set<string>();
    // @ts-expect-error 测试环境无 document, 注入最小实现
    globalThis.document = {
      body: { style: { zoom: "1.25" } },
      documentElement: { classList: { toggle: (c: string, on: boolean) => { on ? classes.add(c) : classes.delete(c); } } },
    };
    applyAccessibility();
    expect(localStorage.getItem("imagefilter-ui-scale")).toBeNull();
    expect((document.body.style as { zoom?: string }).zoom).toBe("");
    localStorage.setItem("imagefilter-ui-scale", "90");
    expect(exportBackup()).not.toContain("ui-scale");
    importBackup(JSON.stringify({ app: "ImageFilter", version: 1, data: { "imagefilter-ui-scale": "110" } }));
    expect(localStorage.getItem("imagefilter-ui-scale")).toBe("90");
    // @ts-expect-error 清理注入
    delete globalThis.document;
  });
});
