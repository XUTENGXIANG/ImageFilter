// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 上下导航栏收展的纯逻辑(可单测)。2026-12-31 重设计:
// 旧方式是栏外侧一个独立圆形按钮(展开态顶栏还在栏内塞一个箭头),
// 与栏本身没有视觉关系、常驻占位、收起后只剩一个圆钮飘在网格上。
// 新方式: 把手是栏外边缘正中一条与栏融为一体的细胶囊抓握条 ——
// 展开时嵌在栏的边缘线上, 收起时栏缩成贴边细条、把手仍在原位,
// 眼睛追踪的是同一条边缘, 不用去找按钮。双击栏空白处也可收展。

export type BarAlign = "top" | "bottom";

/** 把手箭头方向: 指向「收起后栏去往的边缘」展开态 / 指向栏内展开方向收起态 */
export function barChevronRotation(align: BarAlign, expanded: boolean): number {
  // 基础图标是 Down(∨): 顶栏展开态应指上(收起方向)=180, 收起态指下=0;
  // 底栏展开态指下=0, 收起态指上=180。同一图标旋转形变, 不换图标硬切。
  if (align === "top") return expanded ? 180 : 0;
  return expanded ? 0 : 180;
}

/**
 * 双击栏空白收展的守卫: 点在任何交互控件上都不触发,
 * 否则双击按钮/滑杆/下拉会被误判成收栏。label 也算控件 ——
 * 高级选项的勾选行是 label 包 input, 双击文字区 target 是 label 内的
 * span, 不挡的话勾选切换两次之余还会把栏收掉。
 */
export function isBarBlankTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return !target.closest(
    "button, select, input, textarea, label, a, [role='button'], [role='slider'], [data-bar-no-toggle]",
  );
}

/** 把手 aria 文案键: 展开/收起 + 哪条栏, 读屏能分清两个把手 */
export function barHandleLabelKey(align: BarAlign, expanded: boolean): string {
  return `bars.${expanded ? "collapse" : "expand"}${align === "top" ? "Top" : "Bottom"}`;
}
