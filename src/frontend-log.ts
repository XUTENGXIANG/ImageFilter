// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// ═══════════════════════════════════════════════════════
// 前端统一打点 —— 所有前端日志走这里, 经 write_frontend_log 落到后端日志文件。
//
// 纪律(与 applog.rs 同一条):
// - 只记操作与结果(计数、耗时、错误原因), 不记照片内容;
// - 不记密钥: 消息进闸门前先脱敏(token=… / Bearer … 之类一律抹掉),
//   设置变更只记项名不记值(见 logSettingChange);
// - 日志量有界: 同一条消息短时间内重复只记一次(去重合并计数),
//   整体再加一道速率上限 —— 全局错误若陷入循环, 不能把日志文件刷爆,
//   更不能让 IPC 打点反过来拖慢界面。
//
// 本文件不静态 import Tauri: 发送时动态 import, 于是纯逻辑(闸门/脱敏)
// 能被 vitest 直接测, 浏览器预览(vite)里 invoke 失败也静默忽略。
// ═══════════════════════════════════════════════════════

export type FrontendLogLevel = "info" | "warn" | "error";

/** 单条消息上限(与后端 write_frontend_log 的 500 字截断对齐, 前端先截)。 */
export const MAX_MESSAGE_CHARS = 500;
/** 同一 level+消息在此窗口内重复 → 合并, 不重复落盘。 */
export const DEDUPE_WINDOW_MS = 5000;
/** 速率窗口: 窗口内最多落盘条数(错误循环的最后防线)。 */
export const RATE_WINDOW_MS = 10000;
export const RATE_LIMIT = 50;
/** 去重表最多跟踪多少条不同消息(防无界增长; 超出淘汰最旧)。 */
const MAX_TRACKED = 200;

export type GateDecision =
  | { action: "send"; suppressed: number }
  | { action: "suppress"; reason: "duplicate" | "rate" };

interface Tracked {
  lastSentAt: number;
  suppressed: number;
}

/**
 * 打点闸门(纯逻辑, 可单测): 去重 + 速率上限。
 *
 * - 相同 level+消息在 DEDUPE_WINDOW_MS 内重复 → suppress, 计数累积;
 *   窗口过后再来同一条 → send, 并把 suppressed 数带出来,
 *   调用方拼进消息尾巴(「期间重复 N 次已合并」), 不丢"它刷了很多次"这个信息。
 * - RATE_WINDOW_MS 内已落盘 RATE_LIMIT 条 → 新消息 suppress(reason=rate),
 *   同样计数, 窗口过后同条再来会带上合并数。
 */
export class LogGate {
  private tracked = new Map<string, Tracked>();
  private windowStart = 0;
  private windowCount = 0;

  constructor(
    private dedupeWindowMs: number = DEDUPE_WINDOW_MS,
    private rateWindowMs: number = RATE_WINDOW_MS,
    private rateLimit: number = RATE_LIMIT,
  ) {}

  decide(level: FrontendLogLevel, message: string, now: number): GateDecision {
    const key = `${level}\n${message}`;
    const prev = this.tracked.get(key);

    if (prev && now - prev.lastSentAt < this.dedupeWindowMs) {
      prev.suppressed += 1;
      return { action: "suppress", reason: "duplicate" };
    }

    if (now - this.windowStart >= this.rateWindowMs) {
      this.windowStart = now;
      this.windowCount = 0;
    }
    if (this.windowCount >= this.rateLimit) {
      // 没落盘也记账: 之后同条能送出时, 合并数里包含被限流吞掉的这些。
      if (prev) prev.suppressed += 1;
      else this.track(key, { lastSentAt: now - this.dedupeWindowMs, suppressed: 1 });
      return { action: "suppress", reason: "rate" };
    }

    this.windowCount += 1;
    const suppressed = prev?.suppressed ?? 0;
    this.track(key, { lastSentAt: now, suppressed: 0 });
    return { action: "send", suppressed };
  }

  private track(key: string, value: Tracked) {
    // Map 保持插入序: 删后重插 = 刷新新旧顺序; 超上限淘汰最旧的一条。
    this.tracked.delete(key);
    this.tracked.set(key, value);
    if (this.tracked.size > MAX_TRACKED) {
      const oldest = this.tracked.keys().next().value;
      if (oldest !== undefined) this.tracked.delete(oldest);
    }
  }
}

/**
 * 脱敏 + 清理: 全局错误消息可能带 URL 查询串等, 里面的 token 不能进日志。
 * 抹掉 token/password/secret/api-key 的值与 Bearer 凭据; 换行压成空格
 * (防日志注入); 超长截断。
 */
export function sanitizeLogMessage(message: string): string {
  const redacted = message
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***")
    .replace(
      /\b(token|password|passwd|secret|api[-_]?key|authorization)\b(\s*[:=]\s*)[^\s&,;"']+/gi,
      "$1$2***",
    );
  const oneLine = redacted.replace(/[\r\n]+/g, " ").trim();
  return oneLine.length > MAX_MESSAGE_CHARS
    ? `${oneLine.slice(0, MAX_MESSAGE_CHARS)}…`
    : oneLine;
}

/** 把任意异常压成一行可读原因(不带堆栈: 堆栈又长又多半是打包后的无名帧)。 */
export function describeError(e: unknown): string {
  if (e instanceof Error) return e.message ? `${e.name}: ${e.message}` : e.name;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

const gate = new LogGate();

async function send(level: FrontendLogLevel, message: string): Promise<void> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("write_frontend_log", { level, message });
  } catch {
    // 浏览器预览 / IPC 不可用: 日志是 best-effort, 绝不反过来报错。
  }
}

/** 统一打点入口。fire-and-forget: 调用方不用 await, 失败静默。 */
export function frontendLog(level: FrontendLogLevel, message: string): void {
  const cleaned = sanitizeLogMessage(message);
  if (!cleaned) return;
  const decision = gate.decide(level, cleaned, Date.now());
  if (decision.action === "suppress") return;
  const final =
    decision.suppressed > 0
      ? `${cleaned} (期间重复 ${decision.suppressed} 次已合并)`
      : cleaned;
  void send(level, final);
}

export const logInfo = (message: string) => frontendLog("info", message);
export const logWarn = (message: string) => frontendLog("warn", message);
export const logError = (message: string) => frontendLog("error", message);

/**
 * 设置变更打点: 只记分类/项名, **不记值** —— 值可能是路径、模板等用户输入,
 * 排障只需要知道"哪一项被改过"。滑杆连拖会连发同条消息, 闸门去重合并。
 */
export function logSettingChange(item: string): void {
  frontendLog("info", `设置变更: ${item}`);
}

let globalHandlersInstalled = false;

/**
 * 全局错误落盘: window error 事件(等价 window.onerror, 但不覆盖别人挂的
 * handler)+ unhandledrejection。只装一次; 在 main 入口、渲染前调用,
 * 这样首屏渲染期抛的错也进得了日志。
 */
export function installGlobalErrorLogging(): void {
  if (globalHandlersInstalled || typeof window === "undefined") return;
  globalHandlersInstalled = true;

  window.addEventListener("error", (event) => {
    const where =
      event.filename && event.lineno
        ? ` @ ${event.filename.split(/[\\/]/).pop()}:${event.lineno}:${event.colno ?? 0}`
        : "";
    const what = event.error ? describeError(event.error) : event.message;
    frontendLog("error", `未捕获错误: ${what}${where}`);
  });

  window.addEventListener("unhandledrejection", (event) => {
    frontendLog("error", `未处理 Promise 拒绝: ${describeError(event.reason)}`);
  });
}
