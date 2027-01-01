// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 设置弹窗右内容区的顶部避让几何(纯数据, 可单测)。
//
// 关闭按钮由 ui/dialog.tsx 的 DialogContent 绝对定位在弹窗右上角
// (top-2.5 = 10px, icon-sm = size-7 = 28px, 底边在 38px 处),
// 而设置弹窗是 p-0 的左右分栏: 右内容区首行控件右对齐贴边,
// 原先 pt-4(16px)让首行开关(y 18–42)正好压进关闭按钮的
// 区域(y 10–38), 两者重叠(2027-01-01 用户截图)。
//
// 修法: 内容区顶部留一条不滚动的避让带, 滚动区从带下方开始 ——
// 首行控件落在关闭按钮下方, 滚动时内容也不会从按钮底下穿过。
// 避让带左侧放当前分类页面标题(2027-01-01 用户要求填顶部空白),
// 标题与关闭按钮各占一边; 标题字号 15px, 带高 42px 装得下。
// 改 ui/dialog.tsx 关闭按钮的位置/尺寸时, 同步改这里并跑单测。

/** 关闭按钮距弹窗顶部的距离(ui/dialog.tsx 的 top-2.5) */
export const DIALOG_CLOSE_TOP_PX = 10;
/** 关闭按钮边长(button icon-sm 的 size-7) */
export const DIALOG_CLOSE_SIZE_PX = 28;
/** 内容区顶部不滚动避让带的高度: 关闭按钮底边(38) + 4px 呼吸 */
export const SETTINGS_CLOSE_RESERVE_PX = 42;
/** 避让带下方滚动内容自身的上内边距(pt-1) */
export const SETTINGS_PANE_TOP_PAD_PX = 4;

/** 首行控件距弹窗顶部的距离 */
export const SETTINGS_FIRST_ROW_TOP_PX =
  SETTINGS_CLOSE_RESERVE_PX + SETTINGS_PANE_TOP_PAD_PX;
