// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  comparePhotos,
  groupPhotos,
  marqueeSelect,
  parentPath,
  pathSegments,
  selectionForClick,
  typeSelect,
  validateNewName,
  viewModeFromKey,
} from "../finder";
import type { ScannedPhoto } from "../types";

function photo(partial: Partial<ScannedPhoto> & { fileName: string }): ScannedPhoto {
  return {
    path: `C:\\photos\\${partial.fileName}`,
    fileSize: 1000,
    isRaw: false,
    isVideo: false,
    modifiedAt: 0,
    exif: { fileSize: 1000 },
    ...partial,
  };
}

const names = (photos: ScannedPhoto[]) => photos.map((p) => p.fileName);

describe("comparePhotos 排序", () => {
  it("name 自然排序: IMG2 在 IMG10 前, 大小写不敏感", () => {
    const list = [photo({ fileName: "IMG10.jpg" }), photo({ fileName: "img2.jpg" }), photo({ fileName: "IMG1.jpg" })];
    expect(names([...list].sort((a, b) => comparePhotos(a, b, "name", {})))).toEqual([
      "IMG1.jpg",
      "img2.jpg",
      "IMG10.jpg",
    ]);
    const mixed = [photo({ fileName: "B.jpg" }), photo({ fileName: "a.jpg" })];
    expect(names([...mixed].sort((a, b) => comparePhotos(a, b, "name", {})))).toEqual(["a.jpg", "B.jpg"]);
  });

  it("date 新→旧, 同时间名称兜底", () => {
    const list = [
      photo({ fileName: "old.jpg", modifiedAt: 100 }),
      photo({ fileName: "b.jpg", modifiedAt: 300 }),
      photo({ fileName: "a.jpg", modifiedAt: 300 }),
    ];
    expect(names([...list].sort((a, b) => comparePhotos(a, b, "date", {})))).toEqual([
      "a.jpg",
      "b.jpg",
      "old.jpg",
    ]);
  });

  it("size 大→小, 同大小名称兜底", () => {
    const list = [
      photo({ fileName: "small.jpg", fileSize: 10 }),
      photo({ fileName: "b.jpg", fileSize: 99 }),
      photo({ fileName: "a.jpg", fileSize: 99 }),
    ];
    expect(names([...list].sort((a, b) => comparePhotos(a, b, "size", {})))).toEqual([
      "a.jpg",
      "b.jpg",
      "small.jpg",
    ]);
  });

  it("type 按扩展名(不分大小写)→名称, 无扩展名最前", () => {
    const list = [
      photo({ fileName: "b.JPG" }),
      photo({ fileName: "a.cr2" }),
      photo({ fileName: "noext" }),
      photo({ fileName: "a.jpg" }),
    ];
    expect(names([...list].sort((a, b) => comparePhotos(a, b, "type", {})))).toEqual([
      "noext",
      "a.cr2",
      "a.jpg",
      "b.JPG",
    ]);
  });

  it("rating 高→低, 未评分按 0, 同星名称兜底", () => {
    const five = photo({ fileName: "z.jpg" });
    const threeB = photo({ fileName: "b.jpg" });
    const threeA = photo({ fileName: "a.jpg" });
    const none = photo({ fileName: "m.jpg" });
    const ratings = { [five.path]: 5, [threeB.path]: 3, [threeA.path]: 3 };
    const list = [none, threeB, five, threeA];
    expect(names([...list].sort((a, b) => comparePhotos(a, b, "rating", ratings)))).toEqual([
      "z.jpg",
      "a.jpg",
      "b.jpg",
      "m.jpg",
    ]);
  });
});

describe("groupPhotos 分组", () => {
  // 2026-12-31 是周四, 本周一是 12-28
  const now = new Date(2026, 11, 31, 12, 0, 0);
  const at = (y: number, m: number, d: number, h = 10) =>
    photo({ fileName: `${y}-${m}-${d}.jpg`, modifiedAt: new Date(y, m - 1, d, h).getTime() });

  it("date: 今天/昨天/本周/本月/年月, 顺序与 label", () => {
    const groups = groupPhotos(
      [
        at(2025, 3, 1),
        at(2026, 12, 31, 9), // 今天
        at(2026, 12, 30), // 昨天
        at(2026, 12, 29), // 本周二
        at(2026, 12, 15), // 本月
        at(2026, 11, 20),
        at(2026, 12, 31, 23), // 今天(晚些时候)
      ],
      "date",
      now,
    );
    expect(groups.map((g) => g.key)).toEqual([
      "today",
      "yesterday",
      "thisWeek",
      "thisMonth",
      "2026-11",
      "2025-03",
    ]);
    expect(groups.map((g) => g.label)).toEqual(groups.map((g) => g.key));
    expect(groups[0].items).toHaveLength(2);
  });

  it("date: 未来时间归今天, 无效时间归 earlier 垫底", () => {
    const future = photo({ fileName: "future.jpg", modifiedAt: now.getTime() + 86400000 });
    const broken = photo({ fileName: "broken.jpg", modifiedAt: 0 });
    const groups = groupPhotos([broken, future], "date", now);
    expect(groups.map((g) => g.key)).toEqual(["today", "earlier"]);
  });

  it("date: 周一时上周日是昨天不是本周, 上周六落到本月", () => {
    const monday = new Date(2026, 11, 28, 12, 0, 0); // 周一
    const groups = groupPhotos([at(2026, 12, 26), at(2026, 12, 27)], "date", monday);
    expect(groups.map((g) => g.key)).toEqual(["yesterday", "thisMonth"]);
  });

  it("date: 跨年时昨天仍是昨天", () => {
    const jan1 = new Date(2027, 0, 1, 12, 0, 0);
    const groups = groupPhotos([at(2026, 12, 31), at(2026, 12, 1)], "date", jan1);
    expect(groups.map((g) => g.key)).toEqual(["yesterday", "2026-12"]);
  });

  it("type: 扩展名大写分组排序, 无扩展名 NO_EXT 垫底, 组内保序", () => {
    const groups = groupPhotos(
      [
        photo({ fileName: "b.jpg" }),
        photo({ fileName: "x.CR2" }),
        photo({ fileName: "noext" }),
        photo({ fileName: "a.JPG" }),
      ],
      "type",
      now,
    );
    expect(groups.map((g) => g.key)).toEqual(["CR2", "JPG", "NO_EXT"]);
    expect(names(groups[1].items)).toEqual(["b.jpg", "a.JPG"]);
  });

  it("none 单组 all; 空输入返回 []", () => {
    const list = [photo({ fileName: "a.jpg" }), photo({ fileName: "b.jpg" })];
    const groups = groupPhotos(list, "none", now);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("all");
    expect(groups[0].items).toEqual(list);
    expect(groupPhotos([], "none", now)).toEqual([]);
    expect(groupPhotos([], "date", now)).toEqual([]);
    expect(groupPhotos([], "type", now)).toEqual([]);
  });
});

describe("selectionForClick 点击选择", () => {
  const ordered = ["a", "b", "c", "d", "e"];
  const plain = { ctrl: false, shift: false };
  const ctrl = { ctrl: true, shift: false };
  const shift = { ctrl: false, shift: true };
  const ctrlShift = { ctrl: true, shift: true };

  it("单击只选它, 锚点移到它", () => {
    const r = selectionForClick(new Set(["a", "b"]), ordered, "c", plain, "a");
    expect(r.next).toEqual(new Set(["c"]));
    expect(r.anchor).toBe("c");
  });

  it("Ctrl 点选切换: 未选加选, 已选取消, 不动其他", () => {
    const added = selectionForClick(new Set(["a"]), ordered, "c", ctrl, "a");
    expect(added.next).toEqual(new Set(["a", "c"]));
    expect(added.anchor).toBe("c");
    const removed = selectionForClick(added.next, ordered, "a", ctrl, "c");
    expect(removed.next).toEqual(new Set(["c"]));
    expect(removed.anchor).toBe("a");
  });

  it("Shift 从锚点连选(正向/反向), 替换选择且锚点保留", () => {
    const fwd = selectionForClick(new Set(["b"]), ordered, "d", shift, "b");
    expect(fwd.next).toEqual(new Set(["b", "c", "d"]));
    expect(fwd.anchor).toBe("b");
    const back = selectionForClick(fwd.next, ordered, "a", shift, fwd.anchor);
    expect(back.next).toEqual(new Set(["a", "b"]));
    expect(back.anchor).toBe("b");
  });

  it("Ctrl+Shift 连选并入现有选择", () => {
    const r = selectionForClick(new Set(["e"]), ordered, "c", ctrlShift, "a");
    expect(r.next).toEqual(new Set(["e", "a", "b", "c"]));
    expect(r.anchor).toBe("a");
  });

  it("Shift 无锚点/锚点不在列表时退化为单击", () => {
    expect(selectionForClick(new Set(["a"]), ordered, "c", shift, null).next).toEqual(new Set(["c"]));
    const r = selectionForClick(new Set(["a"]), ordered, "c", shift, "gone");
    expect(r.next).toEqual(new Set(["c"]));
    expect(r.anchor).toBe("c");
  });

  it("不修改传入的 current", () => {
    const current = new Set(["a"]);
    selectionForClick(current, ordered, "b", ctrl, "a");
    expect(current).toEqual(new Set(["a"]));
  });
});

describe("marqueeSelect 框选", () => {
  const ordered = ["a", "b", "c", "d"];

  it("非叠加: 只保留框住的, 滤掉不在列表里的残留", () => {
    const r = marqueeSelect(ordered, new Set(["b", "c", "gone"]), new Set(["a"]), false);
    expect(r).toEqual(new Set(["b", "c"]));
  });

  it("叠加(Ctrl 框选): 与框选前选择取并集", () => {
    const r = marqueeSelect(ordered, new Set(["c"]), new Set(["a"]), true);
    expect(r).toEqual(new Set(["a", "c"]));
  });

  it("框住空气: 非叠加清空, 叠加保持原选择", () => {
    expect(marqueeSelect(ordered, new Set(), new Set(["a"]), false)).toEqual(new Set());
    expect(marqueeSelect(ordered, new Set(), new Set(["a"]), true)).toEqual(new Set(["a"]));
  });
});

describe("typeSelect 前缀跳转", () => {
  const ordered = ["p1", "p2", "p3", "p4"];
  const fileNames = { p1: "IMG_001.jpg", p2: "DSC_002.jpg", p3: "img_003.jpg", p4: "DSC_004.jpg" };

  it("从当前位置下一个开始找, 大小写不敏感", () => {
    expect(typeSelect(ordered, fileNames, "img", -1)).toBe("p1");
    expect(typeSelect(ordered, fileNames, "IMG", 0)).toBe("p3");
    expect(typeSelect(ordered, fileNames, "dsc_004", 0)).toBe("p4");
  });

  it("绕一圈循环查找, 唯一匹配是当前项时重新命中它", () => {
    expect(typeSelect(ordered, fileNames, "dsc", 3)).toBe("p2");
    expect(typeSelect(ordered, fileNames, "img_001", 0)).toBe("p1");
  });

  it("无匹配/空前缀/空列表返回 null; Map 形式同样可用", () => {
    expect(typeSelect(ordered, fileNames, "zzz", -1)).toBeNull();
    expect(typeSelect(ordered, fileNames, "", -1)).toBeNull();
    expect(typeSelect([], fileNames, "img", -1)).toBeNull();
    expect(typeSelect(ordered, new Map(Object.entries(fileNames)), "dsc", 1)).toBe("p4");
  });
});

describe("pathSegments / parentPath 路径", () => {
  it("Windows 反斜杠盘符路径", () => {
    expect(pathSegments("C:\\Users\\hsu\\IMG.jpg")).toEqual([
      { label: "C:", path: "C:\\" },
      { label: "Users", path: "C:\\Users" },
      { label: "hsu", path: "C:\\Users\\hsu" },
      { label: "IMG.jpg", path: "C:\\Users\\hsu\\IMG.jpg" },
    ]);
    expect(parentPath("C:\\Users\\hsu")).toBe("C:\\Users");
    expect(parentPath("C:\\Users")).toBe("C:\\");
    expect(parentPath("C:\\")).toBeNull();
    expect(parentPath("C:")).toBeNull();
  });

  it("正斜杠盘符路径保持正斜杠", () => {
    expect(pathSegments("D:/photos/2026")).toEqual([
      { label: "D:", path: "D:/" },
      { label: "photos", path: "D:/photos" },
      { label: "2026", path: "D:/photos/2026" },
    ]);
    expect(parentPath("D:/photos/2026")).toBe("D:/photos");
  });

  it("UNC 路径 server+share 合成根段", () => {
    expect(pathSegments("\\\\nas\\photos\\2026")).toEqual([
      { label: "\\\\nas\\photos", path: "\\\\nas\\photos\\" },
      { label: "2026", path: "\\\\nas\\photos\\2026" },
    ]);
    expect(parentPath("\\\\nas\\photos\\2026")).toBe("\\\\nas\\photos\\");
    expect(parentPath("\\\\nas\\photos")).toBeNull();
  });

  it("POSIX 绝对路径与相对路径, 尾随分隔符忽略", () => {
    expect(pathSegments("/home/hsu/")).toEqual([
      { label: "/", path: "/" },
      { label: "home", path: "/home" },
      { label: "hsu", path: "/home/hsu" },
    ]);
    expect(parentPath("/home")).toBe("/");
    expect(parentPath("/")).toBeNull();
    expect(pathSegments("a/b")).toEqual([
      { label: "a", path: "a" },
      { label: "b", path: "a/b" },
    ]);
    expect(parentPath("a/b")).toBe("a");
    expect(parentPath("a")).toBeNull();
    expect(pathSegments("")).toEqual([]);
    expect(parentPath("")).toBeNull();
  });
});

describe("validateNewName 重命名校验", () => {
  it("正常新名与同名(无操作)都 ok", () => {
    expect(validateNewName("IMG_002.jpg", "IMG_001.jpg")).toEqual({ ok: true });
    expect(validateNewName("IMG_001.jpg", "IMG_001.jpg")).toEqual({ ok: true });
    expect(validateNewName("console.txt", "a.txt")).toEqual({ ok: true });
    expect(validateNewName("auxiliary.jpg", "a.jpg")).toEqual({ ok: true });
  });

  it("空/全空格", () => {
    expect(validateNewName("", "a.jpg")).toEqual({ ok: false, reason: "empty" });
    expect(validateNewName("   ", "a.jpg")).toEqual({ ok: false, reason: "empty" });
  });

  it("含路径分隔符", () => {
    expect(validateNewName("a/b.jpg", "x.jpg")).toEqual({ ok: false, reason: "separator" });
    expect(validateNewName("a\\b.jpg", "x.jpg")).toEqual({ ok: false, reason: "separator" });
  });

  it("非法字符", () => {
    for (const bad of ["a<b.jpg", "a>b.jpg", "a:b.jpg", 'a"b.jpg', "a|b.jpg", "a?b.jpg", "a*b.jpg"]) {
      expect(validateNewName(bad, "x.jpg")).toEqual({ ok: false, reason: "invalidChar" });
    }
  });

  it("尾随点/空格", () => {
    expect(validateNewName("a.jpg.", "x.jpg")).toEqual({ ok: false, reason: "trailingDotOrSpace" });
    expect(validateNewName("a.jpg ", "x.jpg")).toEqual({ ok: false, reason: "trailingDotOrSpace" });
    expect(validateNewName("..", "x.jpg")).toEqual({ ok: false, reason: "trailingDotOrSpace" });
  });

  it("Windows 保留名(不分大小写, 带扩展名也算)", () => {
    for (const bad of ["CON", "con.txt", "PRN.jpg", "AUX", "nul", "COM1", "lpt9.txt"]) {
      expect(validateNewName(bad, "x.jpg")).toEqual({ ok: false, reason: "reserved" });
    }
  });

  it("超过 255 字符", () => {
    expect(validateNewName(`${"a".repeat(251)}.jpg`, "x.jpg")).toEqual({ ok: true }); // 正好 255
    expect(validateNewName(`${"a".repeat(252)}.jpg`, "x.jpg")).toEqual({ ok: false, reason: "tooLong" });
  });
});

describe("viewModeFromKey 视图快捷键", () => {
  it("1/2/3/4 对应 grid/list/columns/gallery", () => {
    expect(viewModeFromKey("1")).toBe("grid");
    expect(viewModeFromKey("2")).toBe("list");
    expect(viewModeFromKey("3")).toBe("columns");
    expect(viewModeFromKey("4")).toBe("gallery");
  });

  it("其他键返回 null", () => {
    expect(viewModeFromKey("0")).toBeNull();
    expect(viewModeFromKey("5")).toBeNull();
    expect(viewModeFromKey("g")).toBeNull();
    expect(viewModeFromKey("")).toBeNull();
  });
});
