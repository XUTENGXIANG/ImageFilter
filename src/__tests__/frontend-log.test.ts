// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  LogGate,
  MAX_MESSAGE_CHARS,
  describeError,
  sanitizeLogMessage,
} from "../frontend-log";

describe("LogGate 去重", () => {
  it("首条放行, 窗口内同条重复被合并计数", () => {
    const gate = new LogGate(5000, 10000, 50);
    expect(gate.decide("info", "打开文件夹", 0)).toEqual({ action: "send", suppressed: 0 });
    expect(gate.decide("info", "打开文件夹", 100)).toEqual({
      action: "suppress",
      reason: "duplicate",
    });
    expect(gate.decide("info", "打开文件夹", 200).action).toBe("suppress");
  });

  it("窗口过后同条再来: 放行并带上期间合并数, 计数清零", () => {
    const gate = new LogGate(5000, 10000, 50);
    gate.decide("error", " boom ", 0);
    gate.decide("error", " boom ", 100);
    gate.decide("error", " boom ", 200);
    expect(gate.decide("error", " boom ", 5000)).toEqual({ action: "send", suppressed: 2 });
    // 清零后下一次窗口外再来, 合并数为 0
    expect(gate.decide("error", " boom ", 10000)).toEqual({ action: "send", suppressed: 0 });
  });

  it("不同消息 / 不同级别互不去重", () => {
    const gate = new LogGate(5000, 10000, 50);
    expect(gate.decide("info", "A", 0).action).toBe("send");
    expect(gate.decide("info", "B", 10).action).toBe("send");
    expect(gate.decide("warn", "A", 20).action).toBe("send");
  });
});

describe("LogGate 速率上限", () => {
  it("窗口内超上限被限流, 窗口滚动后恢复且合并数不丢", () => {
    const gate = new LogGate(1000, 10000, 3);
    expect(gate.decide("info", "m1", 0).action).toBe("send");
    expect(gate.decide("info", "m2", 1).action).toBe("send");
    expect(gate.decide("info", "m3", 2).action).toBe("send");
    expect(gate.decide("info", "m4", 3)).toEqual({ action: "suppress", reason: "rate" });
    expect(gate.decide("info", "m4", 4)).toEqual({ action: "suppress", reason: "rate" });
    // 新窗口: m4 放行, 带上被限流吞掉的 2 次
    expect(gate.decide("info", "m4", 10000)).toEqual({ action: "send", suppressed: 2 });
  });
});

describe("sanitizeLogMessage", () => {
  it("抹掉 token / Bearer 等密钥, 保留其余信息", () => {
    expect(sanitizeLogMessage("配对失败 token=abc123xyz 重试")).toBe("配对失败 token=*** 重试");
    expect(sanitizeLogMessage("Authorization: Bearer abc.def-123")).not.toContain("abc.def");
    expect(sanitizeLogMessage("url?token=secret&x=1")).toBe("url?token=***&x=1");
    expect(sanitizeLogMessage("password: hunter2")).toBe("password: ***");
  });

  it("换行压成空格, 超长截断", () => {
    expect(sanitizeLogMessage("第一行\n第二行\r\n第三行")).toBe("第一行 第二行 第三行");
    const long = sanitizeLogMessage("x".repeat(MAX_MESSAGE_CHARS + 100));
    expect(long.length).toBe(MAX_MESSAGE_CHARS + 1); // + 省略号
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("describeError", () => {
  it("Error / 字符串 / 其它值都压成一行", () => {
    expect(describeError(new Error("坏了"))).toBe("Error: 坏了");
    expect(describeError("直接字符串")).toBe("直接字符串");
    expect(describeError({ code: 42 })).toBe('{"code":42}');
    expect(describeError(undefined)).toBe("undefined");
  });
});
