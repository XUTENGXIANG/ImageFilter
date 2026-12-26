// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FILE_RULE_ORIGINAL,
  SCHEME_STORAGE_KEY,
  SEQ_KEEP,
  SEQ_ONLY,
  isSeqRule,
  keepsOriginalWithSeq,
  readScheme,
  schemeOptions,
  toggleKeepOriginalRule,
  toggleSeqRule,
  writeScheme,
} from "../import-rules";
import type { ImportRule } from "../types";

function stubStorage(store: Record<string, string>) {
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
  });
  return store;
}

afterEach(() => vi.unstubAllGlobals());

describe("readScheme", () => {
  it("没有存过 = null(平铺 + 原名, 老用户行为不变)", () => {
    stubStorage({});
    expect(readScheme()).toBeNull();
  });

  it("读回合法方案", () => {
    stubStorage({
      [SCHEME_STORAGE_KEY]: JSON.stringify({ name: "按日期", folder: "{date}", file: SEQ_ONLY }),
    });
    expect(readScheme()).toEqual({ name: "按日期", folder: "{date}", file: SEQ_ONLY });
  });

  it("空名字 / 缺名字归一成 null(自定义)", () => {
    stubStorage({ [SCHEME_STORAGE_KEY]: JSON.stringify({ name: "", folder: "", file: "" }) });
    expect(readScheme()?.name).toBeNull();
    stubStorage({ [SCHEME_STORAGE_KEY]: JSON.stringify({ folder: "{date}", file: "" }) });
    expect(readScheme()).toEqual({ name: null, folder: "{date}", file: "" });
  });

  it.each([
    ["损坏的 JSON", "{oops"],
    ["不是对象", JSON.stringify("x")],
    ["null", "null"],
    ["folder 不是字符串", JSON.stringify({ name: null, folder: 1, file: "" })],
    ["file 缺失", JSON.stringify({ name: null, folder: "" })],
    ["name 类型不对", JSON.stringify({ name: 3, folder: "", file: "" })],
  ])("%s 一律回落 null, 不把用户带进意外归档结构", (_label, raw) => {
    stubStorage({ [SCHEME_STORAGE_KEY]: raw });
    expect(readScheme()).toBeNull();
  });
});

describe("writeScheme", () => {
  it("写入后能原样读回", () => {
    stubStorage({});
    writeScheme({ name: null, folder: "{camera}", file: SEQ_KEEP });
    expect(readScheme()).toEqual({ name: null, folder: "{camera}", file: SEQ_KEEP });
  });

  it("写入失败静默, 不抛错(隐私模式/配额满)", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
    });
    expect(() => writeScheme({ name: null, folder: "", file: "" })).not.toThrow();
  });
});

describe("schemeOptions", () => {
  const rules = [{ name: "A" }, { name: "B" }] as ImportRule[];

  it("当前名已在列表里就不重复加", () => {
    expect(schemeOptions(rules, "A")).toEqual(["A", "B"]);
  });

  it("当前名不在列表里(还没拉到/已被删)要并进去, 下拉才不说谎", () => {
    expect(schemeOptions(rules, "C")).toEqual(["A", "B", "C"]);
    expect(schemeOptions([], "C")).toEqual(["C"]);
  });

  it("自定义(null)不加任何名字", () => {
    expect(schemeOptions(rules, null)).toEqual(["A", "B"]);
  });
});

describe("序号重命名规则", () => {
  it("两种规范形态钉死, 改了就是老用户归档结构突变", () => {
    expect(SEQ_ONLY).toBe("{seq}.{ext}");
    expect(SEQ_KEEP).toBe("{seq}_{original}.{ext}");
    expect(FILE_RULE_ORIGINAL).toBe("");
  });

  it("isSeqRule / keepsOriginalWithSeq", () => {
    expect(isSeqRule(SEQ_ONLY)).toBe(true);
    expect(isSeqRule("{year}{seq}.{ext}")).toBe(true);
    expect(isSeqRule("{original}.{ext}")).toBe(false);
    expect(isSeqRule("")).toBe(false);
    expect(keepsOriginalWithSeq(SEQ_KEEP)).toBe(true);
    expect(keepsOriginalWithSeq(SEQ_ONLY)).toBe(false);
    expect(keepsOriginalWithSeq("{original}.{ext}")).toBe(false);
  });

  it("勾选框: 没勾 -> 纯序号; 已勾(含非规范模板) -> 回原名", () => {
    expect(toggleSeqRule("")).toBe(SEQ_ONLY);
    expect(toggleSeqRule("{original}.{ext}")).toBe(SEQ_ONLY);
    expect(toggleSeqRule(SEQ_ONLY)).toBe(FILE_RULE_ORIGINAL);
    expect(toggleSeqRule(SEQ_KEEP)).toBe(FILE_RULE_ORIGINAL);
    expect(toggleSeqRule("{year}{seq}.{ext}")).toBe(FILE_RULE_ORIGINAL);
  });

  it("子选项只在纯序号与序号+原名之间来回", () => {
    expect(toggleKeepOriginalRule(SEQ_ONLY)).toBe(SEQ_KEEP);
    expect(toggleKeepOriginalRule(SEQ_KEEP)).toBe(SEQ_ONLY);
  });
});
