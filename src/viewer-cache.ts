// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 查看器已加载大图缓存上限: 此前 loadedSrcRef 是无上限 Record,
// 连翻几百张 RAW/JPG 每张解码位图都被浏览器图片缓存留住,
// WebView2 内存涨到 Chromium OOM 自杀(0xe0000008, 2027-01-01 实机)。
// LRU 封顶: 只留最近 N 张(当前+邻图预取足够), 淘汰的交给浏览器回收。
export const VIEWER_SRC_CACHE_MAX = 16;

export interface LoadedSrc { src: string; kind: "embedded" | "full" | "original" }

export class ViewerSrcCache {
  private map = new Map<string, LoadedSrc>();
  constructor(private max = VIEWER_SRC_CACHE_MAX) {}
  get(path: string): LoadedSrc | undefined {
    const v = this.map.get(path);
    if (v) { this.map.delete(path); this.map.set(path, v); } // 命中刷新新近度
    return v;
  }
  peek(path: string): LoadedSrc | undefined { return this.map.get(path); }
  set(path: string, v: LoadedSrc): void {
    // 全解码不被后到的内嵌预览覆盖(预加载竞态)
    if (this.map.get(path)?.kind === "full" && v.kind === "embedded") return;
    this.map.delete(path);
    this.map.set(path, v);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  get size(): number { return this.map.size; }
}
