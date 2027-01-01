// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 浮层胶囊透明材质(单一 token, 防各处漂移):
// 查看器上/下控制胶囊与主界面顶工具栏/底导入栏共用同一套
// (2027-01-01 用户要求统一)。bg-zinc-900 在浅色主题被重映射为
// 亮灰, /80 透明 + blur-sm 毛玻璃深浅都成立; border-hairline
// 主题感知(深色 white 8% / 浅色 black 7%)。blur 只用 sm 档:
// 大面积 backdrop-blur 在 WebView2 逐帧重绘贵, 不许升档。
export const CHROME_MATERIAL =
  "border border-hairline bg-zinc-900/80 backdrop-blur-sm shadow-lg shadow-black/40";

/** 把手小胶囊: 同材质, 阴影按小尺寸收一档。 */
export const CHROME_MATERIAL_HANDLE =
  "border border-hairline bg-zinc-900/80 backdrop-blur-sm shadow-[0_6px_16px_-6px_rgb(0_0_0/0.32),0_1px_4px_-1px_rgb(0_0_0/0.2)]";

/** 动画期实底变体: 收展弹簧逐帧改尺寸时关 backdrop-blur 切实底
 *  (bg-zinc-900 不带 /80), 落定恢复毛玻璃。见 index.css .motion-no-blur。 */
export const CHROME_MATERIAL_SOLID =
  "border border-hairline bg-zinc-900 shadow-lg shadow-black/40";
export const CHROME_MATERIAL_HANDLE_SOLID =
  "border border-hairline bg-zinc-900 shadow-[0_6px_16px_-6px_rgb(0_0_0/0.32),0_1px_4px_-1px_rgb(0_0_0/0.2)]";
