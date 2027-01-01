// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  DIALOG_CLOSE_SIZE_PX,
  DIALOG_CLOSE_TOP_PX,
  SETTINGS_CLOSE_RESERVE_PX,
  SETTINGS_DIALOG_HEIGHT_PX,
  SETTINGS_DIALOG_WIDTH_PX,
  SETTINGS_FIRST_ROW_TOP_PX,
  SETTINGS_NAV_WIDTH_PX,
} from "../components/settings-layout";

// 防重叠钉子(2027-01-01 用户截图): 设置弹窗右上角关闭按钮与
// 内容区首行右对齐控件(外观类毛玻璃开关)曾重叠。避让带必须
// 完整盖住关闭按钮的纵向范围, 首行必须落在它下方。
describe("设置弹窗关闭按钮避让", () => {
  it("避让带底边在关闭按钮底边之下", () => {
    expect(SETTINGS_CLOSE_RESERVE_PX).toBeGreaterThan(
      DIALOG_CLOSE_TOP_PX + DIALOG_CLOSE_SIZE_PX,
    );
  });

  it("首行控件顶边与关闭按钮底边留有间隙", () => {
    const gap =
      SETTINGS_FIRST_ROW_TOP_PX - (DIALOG_CLOSE_TOP_PX + DIALOG_CLOSE_SIZE_PX);
    expect(gap).toBeGreaterThanOrEqual(8);
  });

  it("避让带不过高, 不把内容顶出 480px 弹窗的合理范围", () => {
    expect(SETTINGS_FIRST_ROW_TOP_PX).toBeLessThanOrEqual(56);
  });

  it("方案 A 微调尺寸: 760×480, 左导航 152", () => {
    expect(SETTINGS_DIALOG_WIDTH_PX).toBe(760);
    expect(SETTINGS_DIALOG_HEIGHT_PX).toBe(480);
    expect(SETTINGS_NAV_WIDTH_PX).toBe(152);
    // 右内容区宽 = 总宽 - 导航, 仍容得下伴侣页长行
    expect(SETTINGS_DIALOG_WIDTH_PX - SETTINGS_NAV_WIDTH_PX).toBeGreaterThan(560);
  });
});
