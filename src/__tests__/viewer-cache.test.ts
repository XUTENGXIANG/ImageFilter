// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { ViewerSrcCache } from "../viewer-cache";

describe("ViewerSrcCache", () => {
  it("封顶淘汰最旧, 命中刷新新近度", () => {
    const c = new ViewerSrcCache(3);
    c.set("a", { src: "a", kind: "full" });
    c.set("b", { src: "b", kind: "full" });
    c.set("c", { src: "c", kind: "full" });
    expect(c.get("a")?.src).toBe("a");
    c.set("d", { src: "d", kind: "full" });
    expect(c.size).toBe(3);
    expect(c.peek("b")).toBeUndefined();
    expect(c.peek("a")?.src).toBe("a");
  });
  it("全解码不被内嵌预览覆盖", () => {
    const c = new ViewerSrcCache(3);
    c.set("a", { src: "full", kind: "full" });
    c.set("a", { src: "emb", kind: "embedded" });
    expect(c.peek("a")?.src).toBe("full");
  });
});
