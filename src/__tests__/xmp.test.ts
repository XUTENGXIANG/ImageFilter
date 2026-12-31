// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { buildDecisionWrite } from "../xmp";

describe("buildDecisionWrite", () => {
  // 颜色标签已下线: 协议字段只做兼容, 恒发"不动"(label=null + clearLabel=false),
  // 旧边车里的 xmp:Label 字节必须原样保留 —— 这条回归测试钉死它,
  // 防止日后有人"顺手"把 clearLabel 改成 true 批量清掉用户旧标签。
  it("恒发 label:null / clearLabel:false(不碰旧 xmp:Label)", () => {
    const w = buildDecisionWrite("a.jpg", new Set(["rating"]), { "a.jpg": 4 });
    expect(w).toEqual({ path: "a.jpg", rating: 4, label: null, clearLabel: false });
  });

  it("0 星是合法值, 不能被当成没设", () => {
    const w = buildDecisionWrite("a.jpg", new Set(["rating"]), { "a.jpg": 0 });
    expect(w.rating).toBe(0);
    expect(w.label).toBeNull();
    expect(w.clearLabel).toBe(false);
  });

  it("未评分的照片按 0 星写; 字段集合为空时 rating=null(不动)", () => {
    expect(buildDecisionWrite("b.jpg", new Set(["rating"]), {}).rating).toBe(0);
    const idle = buildDecisionWrite("b.jpg", new Set(), { "b.jpg": 5 });
    expect(idle).toEqual({ path: "b.jpg", rating: null, label: null, clearLabel: false });
  });
});
