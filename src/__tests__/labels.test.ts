// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LABELS_STORAGE_KEY,
  LABEL_BG,
  LABEL_ORDER,
  isLabel,
  isLabelChord,
  readLabels,
} from "../labels";

function stubStorage(raw: string | null) {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (k === LABELS_STORAGE_KEY ? raw : null),
    setItem: () => {},
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("标签词汇表", () => {
  it("顺序钉死(决定快捷键 Ctrl/Alt+1..5 的对应关系)", () => {
    expect(LABEL_ORDER).toEqual(["red", "yellow", "green", "blue", "purple"]);
    for (const label of LABEL_ORDER) expect(LABEL_BG[label]).toBeTruthy();
  });

  it("isLabel 只认五种合法标签", () => {
    for (const label of LABEL_ORDER) expect(isLabel(label)).toBe(true);
    for (const bad of ["orange", "", "RED", null, undefined, 1, {}, ["red"]]) {
      expect(isLabel(bad)).toBe(false);
    }
  });
});

describe("readLabels", () => {
  it("没存过 = 空", () => {
    stubStorage(null);
    expect(readLabels()).toEqual({});
  });

  it("只保留合法标签, 脏值丢弃(不能带进 xmp:Label)", () => {
    stubStorage(JSON.stringify({ "a.jpg": "red", "b.jpg": "orange", "c.jpg": 3, "d.jpg": null }));
    expect(readLabels()).toEqual({ "a.jpg": "red" });
  });

  it.each([
    ["损坏 JSON", "{oops"],
    ["JSON 字符串", JSON.stringify("red")],
    ["JSON null", "null"],
    ["JSON 数字", "42"],
  ])("%s 一律当空", (_label, raw) => {
    stubStorage(raw);
    expect(readLabels()).toEqual({});
  });
});

describe("isLabelChord(打标签修饰键)", () => {
  const ev = (ctrlKey: boolean, metaKey: boolean, altKey: boolean) => ({
    ctrlKey,
    metaKey,
    altKey,
  });

  it("ctrl 方案: Ctrl 或 Cmd 命中, Alt 参与则不命中", () => {
    expect(isLabelChord(ev(true, false, false), "ctrl")).toBe(true);
    expect(isLabelChord(ev(false, true, false), "ctrl")).toBe(true);
    expect(isLabelChord(ev(true, false, true), "ctrl")).toBe(false);
    expect(isLabelChord(ev(false, false, true), "ctrl")).toBe(false);
    expect(isLabelChord(ev(false, false, false), "ctrl")).toBe(false);
  });

  it("alt 方案: 只有 Alt 单独按下才命中", () => {
    expect(isLabelChord(ev(false, false, true), "alt")).toBe(true);
    expect(isLabelChord(ev(true, false, true), "alt")).toBe(false);
    expect(isLabelChord(ev(false, true, true), "alt")).toBe(false);
    expect(isLabelChord(ev(true, false, false), "alt")).toBe(false);
  });

  it("Ctrl+Alt 同按两个方案都不认领(不会打两次标签)", () => {
    const both = ev(true, false, true);
    expect(isLabelChord(both, "ctrl")).toBe(false);
    expect(isLabelChord(both, "alt")).toBe(false);
  });
});
