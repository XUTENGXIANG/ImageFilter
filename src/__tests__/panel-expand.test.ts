// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { advanceExpand, folderExpandKey } from "../panel-expand";

describe("folderExpandKey 详情栏只在有图片的文件夹自动展开", () => {
  it("扫描中图片数未定版: null, 不提前弹", () => {
    expect(folderExpandKey("F:\\照片", true, 0)).toBeNull();
    expect(folderExpandKey("F:\\照片", true, 958)).toBeNull();
  });

  it("定版有图片: 文件夹路径; 空/无图片/未选: 空串不弹", () => {
    expect(folderExpandKey("F:\\照片", false, 958)).toBe("F:\\照片");
    expect(folderExpandKey("F:\\空", false, 0)).toBe("");
    expect(folderExpandKey("", false, 0)).toBe("");
  });
});

describe("advanceExpand 展开状态机", () => {
  const run = (keys: (string | null)[]) => {
    let last: string | null = null;
    return keys.map((k) => {
      const r = advanceExpand(last, k);
      last = r.lastExpanded;
      return r.expand;
    });
  };

  it("进有图文件夹弹一次; 同文件夹刷新(经扫描态)不重复弹, 手动收起得尊重", () => {
    expect(run([null, "A", null, "A"])).toEqual([false, true, false, false]);
  });

  it("进空文件夹不弹; 之后再进有图文件夹仍弹", () => {
    expect(run(["A", null, "", null, "A"])).toEqual([true, false, false, false, true]);
  });

  it("换到另一个有图文件夹再弹", () => {
    expect(run(["A", null, "B"])).toEqual([true, false, true]);
  });
});
