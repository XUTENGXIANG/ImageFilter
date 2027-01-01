// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// ═══════════════════════════════════════════════════════════════════
// 物理动效引擎(自研, 零依赖): 弹簧 + 橡皮筋 + 惯性 + 速度追踪
//
// 来源: 2026-12-31 自 if-editor(src/editor/spring.ts)原样移植 ——
// 那边已实机验证过 iOS 级手感(可打断、速度连续、橡皮筋、动量投影),
// IF 按同一标准优化动效, 物理模型与参数分档不另发明数值, 两边共用
// 一套规格; 改预设/调参须与 if-editor 同步, 免得两边手感漂移。
// 本文件只含引擎, 不含任何组件集成; 调用方接入时只写
// transform/opacity 并用 ref 直写, 不触发 React 重渲染。
//
// 设计依据(WWDC18 Designing Fluid Interfaces / WWDC25 Liquid Glass):
// 流体界面的本质不是"动画播得漂亮", 而是行为像物理实体:
//   1. 可打断: 任何动画中途可改目标, 从当前呈现值继续, 不跳变;
//   2. 速度连续: 打断/手势释放时新动画继承当前速度, 无"撞墙"感;
//   3. 动量投影: 释放后按速度投影落点, 而非就近吸附;
//   4. 边界橡皮筋: 越界阻力渐增, 永不硬停;
//   5. 形变而非淡入淡出: 元素 morph(拉伸/融合/分离), 保持空间连续。
// 弹簧是唯一同时满足 1+2 的模型 —— 它没有固定时长, 只有状态(x, v)
// 与目标, 改目标只是换个引力中心。
//
// 参数体系: Apple 用 response(秒, 到达目标的快慢)+ dampingRatio ζ
// (1=临界阻尼无过冲, <1 过冲) 描述弹簧, 换算到物理量:
//   ω0 = 2π/response,  k = m·ω0²,  c = 2ζ·√(k·m)
// 本文件预设以 k/c 写死(与 if-editor 共享规格), 对应关系:
//   gentle k=170 c=26 → response≈0.48s ζ≈1.00(临界, 无过冲)
//     ≈ Apple "move/reposition" ζ=1.0 response=0.4, 稍缓, 给大元素
//   snappy k=320 c=30 → response≈0.35s ζ≈0.84(微过冲)
//     ≈ Apple "drawer/sheet" ζ=0.8 response=0.3 / "rotation" ζ=0.8/0.4
//   bouncy k=260 c=20 → response≈0.39s ζ≈0.62(过冲约 8%)
//     比 Apple 常规更弹, 只给带手势动量/庆祝感的小元素(toast/星)
//   stiff  k=500 c=38 → response≈0.28s ζ≈0.85
//     给跟手类(滚轮缩放跟随/选中框前导边), 快但不抖
// Apple 的取法原则: 默认 ζ=1 不打扰; 只有手势本身带了动量(甩/拖
// 释放)才加过冲(ζ≈0.8)。本应用照此分配, 见各调用处注释。
//
// 橡皮筋: iOS UIScrollView 经典近似式(Grant Paul 2012 起广泛流传,
// Apple 未公开, 作近似): f(x) = (1 − 1/(x·c/d + 1))·d, c=0.55,
// d=容器尺寸。起步斜率 c(跟手 55%), 渐近 d, 越拉越沉。
//
// 惯性: 指数衰减 v(t)=v0·e^(−t/τ)。iOS 滚动 decelerationRate
// normal=0.998/ms → τ≈500ms, fast=0.99/ms → τ≈100ms。桌面鼠标
// 拖拽没有手指的持续接触, 500ms 太飘、100ms 太死, 取 τ=325ms
// (等效 rate≈0.9969/ms), 投影距离 = v·τ。
//
// 性能: 全局单 rAF 合并调度, 无动画自动停; 积分用半隐式欧拉 +
// 子步(≤1/480s)保证 stiff 档在低帧下稳定; 调用方只写
// transform/opacity, 不触发 React 重渲染(见各组件 ref 直写)。
// prefers-reduced-motion: 动画直接到位。低帧降级: 帧时 EMA 持续
// >26ms 时 decorative 动画直接到位, 保跟手类动画帧率。降级带墙钟
// 过期 + EMA 时间衰减: 否则 decorative 全被跳过 → 调度器不再跑 →
// EMA 永远冻在慢帧值, 降级锁死再也恢复不了(见 FrameRateMonitor)。
// ═══════════════════════════════════════════════════════════════════

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
}

/** 共享预设(与 if-editor 同一规格, 改动须两边一起改) */
export const SPRING_PRESETS = {
  gentle: { stiffness: 170, damping: 26, mass: 1 },
  snappy: { stiffness: 320, damping: 30, mass: 1 },
  bouncy: { stiffness: 260, damping: 20, mass: 1 },
  stiff: { stiffness: 500, damping: 38, mass: 1 },
} as const satisfies Record<string, SpringConfig>;

export type SpringPreset = keyof typeof SPRING_PRESETS;

/** response/dampingRatio → 物理量(校准/汇报用, 也可直接造弹簧) */
export function springFromResponse(
  responseSec: number,
  dampingRatio: number,
  mass = 1,
): SpringConfig {
  const omega = (2 * Math.PI) / responseSec;
  return {
    stiffness: mass * omega * omega,
    damping: 2 * dampingRatio * mass * omega,
    mass,
  };
}

/** 物理量 → response/dampingRatio(反查预设落在哪一档) */
export function springToResponse(cfg: SpringConfig): {
  responseSec: number;
  dampingRatio: number;
} {
  const mass = cfg.mass ?? 1;
  const omega = Math.sqrt(cfg.stiffness / mass);
  return {
    responseSec: (2 * Math.PI) / omega,
    dampingRatio: cfg.damping / (2 * Math.sqrt(cfg.stiffness * mass)),
  };
}

/** 可调手感常量集中处(实机验收后只调这里; 数值与 if-editor 一致) */
export const MOTION_TUNING = {
  /** 惯性时间常数(秒): 释放速度衰减到 1/e 的时间 */
  inertiaTauSec: 0.325,
  /** 橡皮筋常数 c(UIScrollView 近似值) */
  rubberBandC: 0.55,
  /** 选中框 morph: 前导边/后随边刚度差越大拉伸越明显(IF 网格选中框) */
  morphLead: SPRING_PRESETS.stiff,
  morphTrail: SPRING_PRESETS.gentle,
  /** 滑杆手柄: 按下放大倍数 / 拖动最大额外拉伸(IF 阈值等滑杆) */
  thumbPressScale: 1.35,
  thumbMaxStretch: 0.5,
  /** 切图滑入距离(px)/微缩放(IF 查看器切图) */
  photoSlidePx: 26,
  photoSlideScale: 0.988,
  /** toast 进出拉伸 */
  toastStretchX: 1.05,
  toastStretchY: 0.94,
  // ── IF 特有交互调参(2026-12-31 集成时按下列依据定, 实机后只调这里) ──
  /** toast 入场下落距离(px): 与顶部偏移 top-16 同量级, 不抢视线 */
  toastRisePx: 12,
  /** 小元素点按弹跳初速(缩放/秒): bouncy 弹簧下峰值约 +18%, 星/勾选/色点共用 */
  popVelocity: 7,
  /** 徽标 materialize 起始缩放: 从"长出来"而不是淡入 */
  materializeFromScale: 0.5,
  /** 网格 FLIP 只动视口内卡片且封顶: 屏外写 transform 会击穿
   *  content-visibility 的跳过渲染, 56 张约覆盖一屏半 */
  flipMaxCards: 56,
  /** 选中框 morph 瞬移阈值(×视口高): 再远就是一条跨屏色带, 不如瞬移 */
  morphSnapRatio: 1.5,
  /** 弹窗生长起始缩放: 中心微缩放, 不做夸张的 zoom-in */
  dialogFromScale: 0.96,
  /** 弹窗入场上浮距离(px) */
  dialogRisePx: 8,
  /** 查看器控制栏(上下胶囊+翻页按钮)显隐弹簧: gentle 同档,
   *  收展可打断、速度连续; 单独命名方便实机后只调这一处 */
  chromeSpring: SPRING_PRESETS.gentle,
  /** 控制栏收起时向边缘收缩的位移(px): 顶栏上移/底栏下移同量 */
  chromeHideOffsetPx: 18,
  /** 控制栏收起时缩放下限: 从边缘"缩回去"而不是整块淡出 */
  chromeFromScale: 0.96,
  /** 控制栏内容交错浮现的位移(px): 胶囊先到, 内容随后落定 */
  chromeContentRisePx: 6,
  /** 翻页按钮收起时向左右边缘收缩的位移(px) */
  chromeNavOffsetPx: 14,
  /** 鼠标靠近上下边缘多少 px 算边缘唤醒 */
  chromeEdgeWakePx: 56,
  /** 控制栏静止多久自动收起(ms) */
  chromeAutoHideMs: 2000,
  // ── 主界面四悬浮面板(上工具栏/下导入栏/左设备/右信息)收展 ──
  // 与查看器控制栏同一语言: 从边缘/锚点弹簧生长, 内容交错浮现,
  // 收起向边缘收缩消散。尺寸本身仍走布局弹簧(高度/宽度), 网格
  // 内边距随 ResizeObserver 同步, 不跳变。
  /** 面板收展弹簧: gentle 同档, 可打断速度连续 */
  panelSpring: SPRING_PRESETS.gentle,
  /** 面板收起时向边缘收缩的位移(px) */
  panelHideOffsetPx: 14,
  /** 面板收起时缩放下限(锚点在边缘侧) */
  panelFromScale: 0.97,
  /** 面板内容交错浮现位移(px): 壳先长, 内容随后落定 */
  panelContentRisePx: 8,
  /** 面板圆角形变: 收起态更圆(胶囊感) → 展开态 rounded-2xl */
  panelRadiusFromPx: 24,
  panelRadiusToPx: 16,
  // ── 上下导航栏边缘把手(2026-12-31 重设计: 取消独立圆按钮) ──
  /** 把手胶囊常态宽/高(px): 与栏融为一体的细抓握条, 不是悬浮圆钮 */
  barHandleW: 56,
  barHandleH: 18,
  /** 悬停/聚焦时把手横向生长倍率:  affordance 靠形变说话 */
  barHandleHoverScaleX: 1.25,
  /** 把手形变弹簧: stiff 跟手, 收展中途反点速度连续 */
  barHandleSpring: SPRING_PRESETS.stiff,
  // ── 弹窗内容交错 + 设置分类 ──
  /** 弹窗内每块内容交错浮现的进度错峰(占总进度的比例) */
  dialogStaggerStep: 0.12,
  /** 弹窗内容交错上浮距离(px) */
  dialogStaggerRisePx: 6,
  /** 设置分类选中指示流动弹簧 */
  settingsNavSpring: SPRING_PRESETS.snappy,
  /** 设置分类内容切换上浮距离(px) */
  settingsPaneRisePx: 8,
  /** tooltip materialize 起始缩放/上浮距离: 小弹簧长出来, 不抢戏 */
  tooltipFromScale: 0.94,
  tooltipRisePx: 3,
  // ── 低帧降级(FrameRateMonitor) ──
  /** 帧时 EMA 超过此值(ms)算慢帧 */
  degradedFrameMs: 26,
  /** 连续慢帧超过此数才降级(防一两次毛刺误伤) */
  degradedSlowFrames: 30,
  /** 降级墙钟过期(ms): 无新帧喂入超过此时长, 降级自动解除,
   *  下一个 decorative 动画当探针真跑, 还慢会重新降级 */
  degradedExpiryMs: 1200,
  /** EMA 向常态帧时(16.7ms)衰减的时间常数(ms) */
  degradedDecayTauMs: 600,
} as const;

// ── 减少动效 / 低帧降级 ─────────────────────────────────────────────

let reducedMotionCache: boolean | null = null;
export function prefersReducedMotion(): boolean {
  try { if (localStorage.getItem("imagefilter-reduce-motion") === "1") return true; } catch {}
  if (typeof window === "undefined" || !window.matchMedia) return false;
  if (reducedMotionCache === null) {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionCache = mq.matches;
    mq.addEventListener?.("change", (e) => {
      reducedMotionCache = e.matches;
    });
  }
  return reducedMotionCache;
}

const FRAME_BASELINE_MS = 16.7;

/**
 * 帧率监视器: 调度器每帧喂帧时, decorative 动画据此降级。
 *
 * 防锁死是本类的存在理由: 旧实现 EMA 只在调度器跑时更新, 一旦
 * 降级, decorative 动画全部直接到位、调度器停转, EMA 冻在慢帧
 * 值上永远 >26 —— 机器恢复了也再没机会证明。修法两层:
 *  1. EMA 按墙钟向常态帧时指数衰减(τ=degradedDecayTauMs),
 *     慢帧计数同步衰减 —— 停跑本身就是"现在不卡"的弱证据;
 *  2. 超过 degradedExpiryMs 没有新帧, 直接清零降级状态, 下一个
 *     decorative 动画当探针真跑; 还慢就重新攒慢帧再降级。
 * 时间由调用方注入(nowMs), 纯状态机可单测。
 */
export class FrameRateMonitor {
  private emaMs = FRAME_BASELINE_MS;
  private slowFrames = 0;
  /** 最后一帧的墙钟时刻; 查询不刷新它, 否则频繁查询会把过期永远推后 */
  private lastFrameMs: number | null = null;
  /** 衰减已推进到的时刻(增量衰减, 重复查询不重复扣) */
  private lastDecayMs: number | null = null;

  private clear() {
    this.emaMs = FRAME_BASELINE_MS;
    this.slowFrames = 0;
  }

  private decayBy(ms: number) {
    if (ms <= 0) return;
    if (ms >= MOTION_TUNING.degradedExpiryMs) {
      this.clear();
      return;
    }
    const keep = Math.exp(-ms / MOTION_TUNING.degradedDecayTauMs);
    this.emaMs = FRAME_BASELINE_MS + (this.emaMs - FRAME_BASELINE_MS) * keep;
    this.slowFrames = Math.floor(this.slowFrames * keep);
  }

  /**
   * 把状态衰减到 nowMs: 只衰减"空闲"部分 —— 最后一帧后 50ms 内
   * 算动画还在跑, 不衰减(否则慢帧计数逐帧被衰减吃掉, 永不降级);
   * 超过 degradedExpiryMs 没新帧直接清零(墙钟过期)。
   */
  private decayTo(nowMs: number) {
    if (this.lastFrameMs === null) return;
    if (nowMs - this.lastFrameMs >= MOTION_TUNING.degradedExpiryMs) {
      this.clear();
      this.lastDecayMs = nowMs;
      return;
    }
    const from = Math.max(this.lastDecayMs ?? 0, this.lastFrameMs + 50);
    if (nowMs > from) {
      this.decayBy(nowMs - from);
      this.lastDecayMs = nowMs;
    }
  }

  /** 喂一帧: dtMs 为帧间隔, nowMs 为墙钟时刻 */
  note(dtMs: number, nowMs: number) {
    this.decayTo(nowMs);
    this.lastFrameMs = nowMs;
    this.lastDecayMs = nowMs;
    if (dtMs <= 0 || dtMs > 250) return; // 切后台的大间隔不算卡
    // α 按帧时换算(τ≈200ms): 16.7ms 帧 α≈0.08 与旧固定权重一致,
    // 慢帧权重自动变大, 持续卡顿更快被确认
    const alpha = 1 - Math.exp(-dtMs / 200);
    this.emaMs = this.emaMs * (1 - alpha) + dtMs * alpha;
    this.slowFrames = this.emaMs > MOTION_TUNING.degradedFrameMs ? this.slowFrames + 1 : 0;
  }

  isDegraded(nowMs: number): boolean {
    this.decayTo(nowMs);
    return (
      this.emaMs > MOTION_TUNING.degradedFrameMs &&
      this.slowFrames > MOTION_TUNING.degradedSlowFrames
    );
  }
}

const frameMonitor = new FrameRateMonitor();

export function isMotionDegraded(): boolean {
  return frameMonitor.isDegraded(
    typeof performance !== "undefined" ? performance.now() : 0,
  );
}
function noteFrame(dtMs: number, nowMs: number) {
  frameMonitor.note(dtMs, nowMs);
}

// ── 单维弹簧(纯状态机, 可单测) ─────────────────────────────────────

const REST_POS_EPS = 0.01;
const REST_VEL_EPS = 0.01;

export class Spring {
  x: number;
  v: number;
  target: number;
  readonly cfg: Required<SpringConfig>;
  /** 静止判定阈值(按量纲调: px 用 0.01 太严时可放大) */
  restEps: number;

  constructor(from: number, target: number, cfg: SpringConfig, velocity = 0, restEps = REST_POS_EPS) {
    this.x = from;
    this.v = velocity;
    this.target = target;
    this.cfg = { mass: 1, ...cfg };
    this.restEps = restEps;
  }

  /** 改目标: 位置/速度原样保留 —— 打断的速度连续就靠这一行 */
  retarget(target: number, velocity?: number) {
    this.target = target;
    if (velocity !== undefined) this.v = velocity;
  }

  get atRest(): boolean {
    return (
      Math.abs(this.x - this.target) <= this.restEps &&
      Math.abs(this.v) <= Math.max(REST_VEL_EPS, this.restEps * 4)
    );
  }

  /** 推进 dt 秒(子步半隐式欧拉), 返回是否已静止 */
  step(dt: number): boolean {
    if (this.atRest) {
      this.x = this.target;
      this.v = 0;
      return true;
    }
    const { stiffness: k, damping: c, mass: m } = this.cfg;
    const sub = Math.max(1, Math.ceil(dt / (1 / 480)));
    const h = dt / sub;
    for (let i = 0; i < sub; i++) {
      const a = (-k * (this.x - this.target) - c * this.v) / m;
      this.v += a * h;
      this.x += this.v * h;
    }
    if (this.atRest) {
      this.x = this.target;
      this.v = 0;
      return true;
    }
    return false;
  }
}

// ── 全局 rAF 调度(合并所有动画, 静止自动停) ────────────────────────

interface Tickable {
  /** 返回 true = 已结束, 可摘除 */
  tick: (dtSec: number) => boolean;
}

const tickables = new Set<Tickable>();
let rafId = 0;
let lastTs = 0;

function schedulerLoop(ts: number) {
  rafId = 0;
  const dtMs = lastTs ? ts - lastTs : 16.7;
  lastTs = ts;
  noteFrame(dtMs, ts);
  const dt = Math.min(0.05, Math.max(0.0001, dtMs / 1000));
  for (const t of [...tickables]) {
    if (t.tick(dt)) tickables.delete(t);
  }
  if (tickables.size > 0) {
    rafId = requestAnimationFrame(schedulerLoop);
  } else {
    lastTs = 0;
  }
}

function schedule(t: Tickable) {
  tickables.add(t);
  if (!rafId && typeof requestAnimationFrame !== "undefined") {
    lastTs = 0;
    rafId = requestAnimationFrame(schedulerLoop);
  }
}

// ── 多维弹簧动画 ────────────────────────────────────────────────────

export interface SpringHandle {
  /** 改目标(可打断): 未给 velocity 时继承当前速度 */
  retarget: (to: number[], velocity?: number[]) => void;
  /** 立即停在当前呈现值 */
  stop: () => void;
  /** 跳到目标并结束(降级/清理用) */
  finish: () => void;
  readonly value: number[];
  readonly velocity: number[];
  readonly done: boolean;
}

export interface AnimateSpringOptions {
  from: number[];
  to: number[];
  /** 预设名或自定义; 每维可给不同配置(数组) */
  config: SpringPreset | SpringConfig | (SpringPreset | SpringConfig)[];
  velocity?: number[];
  /** 静止阈值(按量纲; px 建议 0.05, 比例建议 0.0005) */
  restEps?: number;
  /** 装饰动画: 低帧/减少动效时直接到位, 不占帧 */
  decorative?: boolean;
  onUpdate: (value: number[], velocity: number[]) => void;
  onRest?: () => void;
}

function resolveCfg(c: SpringPreset | SpringConfig): SpringConfig {
  return typeof c === "string" ? SPRING_PRESETS[c] : c;
}

export function animateSpring(opts: AnimateSpringOptions): SpringHandle {
  const cfgs = Array.isArray(opts.config) ? opts.config : opts.from.map(() => opts.config as SpringPreset | SpringConfig);
  const springs = opts.from.map(
    (x, i) =>
      new Spring(x, opts.to[i] ?? x, resolveCfg(cfgs[i] ?? cfgs[0]), opts.velocity?.[i] ?? 0, opts.restEps),
  );
  let done = false;
  let restCb = opts.onRest;

  const emit = () => opts.onUpdate(springs.map((s) => s.x), springs.map((s) => s.v));
  const finishNow = () => {
    if (done) return;
    done = true;
    tickables.delete(tickable);
    springs.forEach((s) => {
      s.x = s.target;
      s.v = 0;
    });
    emit();
    restCb?.();
  };
  const tickable: Tickable = {
    tick: (dt) => {
      if (done) return true;
      let allRest = true;
      for (const s of springs) if (!s.step(dt)) allRest = false;
      emit();
      if (allRest) {
        done = true;
        restCb?.();
        return true;
      }
      return false;
    },
  };

  const handle: SpringHandle = {
    retarget: (to, velocity) => {
      springs.forEach((s, i) => s.retarget(to[i] ?? s.target, velocity?.[i]));
      if (done) {
        // 已结束的动画被重新激活: 从当前值继续(速度已清零, 除非显式给)
        done = false;
        if (prefersReducedMotion() || (opts.decorative && isMotionDegraded())) finishNow();
        else schedule(tickable);
      }
    },
    stop: () => {
      done = true;
      tickables.delete(tickable);
    },
    finish: finishNow,
    get value() {
      return springs.map((s) => s.x);
    },
    get velocity() {
      return springs.map((s) => s.v);
    },
    get done() {
      return done;
    },
  };

  if (prefersReducedMotion() || (opts.decorative && isMotionDegraded())) {
    // 降级: 直接到位, 但保持 onUpdate/onRest 语义(异步一帧, 免得调用方
    // 在构造期就收到回调造成状态竞态)
    done = false;
    queueMicrotask(finishNow);
    return handle;
  }
  emit(); // 首帧立即呈现 from 值, 不等下一帧(响应性)
  schedule(tickable);
  return handle;
}

// ── 橡皮筋 / 惯性 / 动量投影 ────────────────────────────────────────

/**
 * iOS 式橡皮筋: 越界距离 x → 显示位移。
 * f(x) = x·d·c/(d + c·|x|), 单调递增、斜率递减、渐近 d。
 */
export function rubberBand(overshoot: number, dimension: number, c: number = MOTION_TUNING.rubberBandC): number {
  if (!Number.isFinite(overshoot) || dimension <= 0) return 0;
  const x = Math.abs(overshoot);
  const y = (x * dimension * c) / (dimension + c * x);
  return overshoot < 0 ? -y : y;
}

/** 把值钳进 [min,max], 越界部分橡皮筋衰减(dimension=容器尺寸) */
export function rubberBandClamp(
  value: number,
  min: number,
  max: number,
  dimension: number,
  c: number = MOTION_TUNING.rubberBandC,
): number {
  if (value < min) return min + rubberBand(value - min, dimension, c);
  if (value > max) return max + rubberBand(value - max, dimension, c);
  return value;
}

/** 惯性投影: 以初速 v(px/s)指数衰减 τ 后滑行的总距离 = v·τ */
export function projectMomentum(velocity: number, tauSec = MOTION_TUNING.inertiaTauSec): number {
  return velocity * tauSec;
}

/** 速度指数衰减一步 */
export function decayVelocity(v: number, dtSec: number, tauSec = MOTION_TUNING.inertiaTauSec): number {
  return v * Math.exp(-dtSec / tauSec);
}

// ── 惯性滑行(带边界弹簧回弹, 多维) ────────────────────────────────

export interface InertiaHandle {
  stop: () => void;
  readonly value: number[];
  readonly velocity: number[];
  readonly done: boolean;
}

export interface AnimateInertiaOptions {
  from: number[];
  velocity: number[];
  /** 每维 [min,max]; 越界后该维切弹簧拉回边界(带入当前速度, 自然过冲回弹) */
  bounds?: ([number, number] | null)[];
  tauSec?: number;
  /** 边界回弹弹簧(默认 snappy: ζ≈0.84, 带手势动量才允许的过冲) */
  bounceConfig?: SpringPreset | SpringConfig;
  restEps?: number;
  onUpdate: (value: number[], velocity: number[]) => void;
  onRest?: () => void;
}

/**
 * 释放后的物理: 界内指数衰减滑行; 撞边不硬停 —— 切到弹簧把值拉回
 * 边界, 入射速度原样带入, 于是先越界一小段再弹回, 即橡皮筋回弹。
 * 初值已越界(橡皮筋拖出后释放)同理直接弹簧回界。
 */
export function animateInertia(opts: AnimateInertiaOptions): InertiaHandle {
  const tau = opts.tauSec ?? MOTION_TUNING.inertiaTauSec;
  const eps = opts.restEps ?? 0.05;
  const pos = [...opts.from];
  const vel = [...opts.velocity];
  const bounce: (Spring | null)[] = pos.map(() => null);
  let done = false;

  const enterBounce = (i: number) => {
    const b = opts.bounds?.[i];
    if (!b) return;
    const target = Math.min(b[1], Math.max(b[0], pos[i]));
    bounce[i] = new Spring(pos[i], target, resolveCfg(opts.bounceConfig ?? "snappy"), vel[i], eps);
  };
  pos.forEach((_, i) => {
    const b = opts.bounds?.[i];
    if (b && (pos[i] < b[0] || pos[i] > b[1])) enterBounce(i);
  });

  const tickable: Tickable = {
    tick: (dt) => {
      if (done) return true;
      let allRest = true;
      for (let i = 0; i < pos.length; i++) {
        if (bounce[i]) {
          const s = bounce[i]!;
          const rest = s.step(dt);
          pos[i] = s.x;
          vel[i] = s.v;
          if (!rest) allRest = false;
          continue;
        }
        // 界内: 解析积分指数衰减(帧率无关): Δx = v·τ·(1−e^(−dt/τ))
        const decay = Math.exp(-dt / tau);
        pos[i] += vel[i] * tau * (1 - decay);
        vel[i] *= decay;
        const b = opts.bounds?.[i];
        if (b && (pos[i] < b[0] || pos[i] > b[1])) {
          enterBounce(i);
          allRest = false;
        } else if (Math.abs(vel[i]) > eps * 4) {
          allRest = false;
        } else {
          vel[i] = 0;
        }
      }
      opts.onUpdate([...pos], [...vel]);
      if (allRest) {
        done = true;
        opts.onRest?.();
        return true;
      }
      return false;
    },
  };

  if (prefersReducedMotion()) {
    queueMicrotask(() => {
      if (done) return;
      pos.forEach((_, i) => {
        const b = opts.bounds?.[i];
        if (b) pos[i] = Math.min(b[1], Math.max(b[0], pos[i]));
        vel[i] = 0;
      });
      done = true;
      opts.onUpdate([...pos], [...vel]);
      opts.onRest?.();
    });
  } else {
    schedule(tickable);
  }

  return {
    stop: () => {
      done = true;
      tickables.delete(tickable);
    },
    get value() {
      return [...pos];
    },
    get velocity() {
      return [...vel];
    },
    get done() {
      return done;
    },
  };
}

// ── 手势速度追踪 ────────────────────────────────────────────────────

/**
 * 指针速度估计: 保留最近 ~120ms 采样, 用首尾差分(对抖动比逐帧差分稳,
 * 对变速比长窗口跟手)。释放时取 velocity() 作为惯性/弹簧初速 ——
 * 这是"手势与动画无缝衔接"的关键一环。
 */
export class VelocityTracker {
  private samples: { t: number; x: number; y: number }[] = [];

  reset(x: number, y: number, tMs: number) {
    this.samples = [{ t: tMs, x, y }];
  }

  push(x: number, y: number, tMs: number) {
    this.samples.push({ t: tMs, x, y });
    const cutoff = tMs - 120;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) this.samples.shift();
  }

  /** px/s; 采样不足/静止过久返回 0 */
  velocity(nowMs: number): { x: number; y: number } {
    const s = this.samples;
    if (s.length < 2) return { x: 0, y: 0 };
    const last = s[s.length - 1];
    if (nowMs - last.t > 80) return { x: 0, y: 0 }; // 按住不动再松手: 无动量
    const first = s[0];
    const dt = (last.t - first.t) / 1000;
    if (dt <= 0.001) return { x: 0, y: 0 };
    return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
  }
}

/**
 * 速度→形变拉伸量(液态感): 沿运动方向拉长、垂直压扁, 体积近似守恒。
 * tanh 饱和, 速度再大也不无限拉。返回 [scaleAlong, scalePerp] 增量系数。
 */
export function velocityStretch(speedPxPerSec: number, maxStretch = 0.35): number {
  return maxStretch * Math.tanh(Math.abs(speedPxPerSec) / 900);
}
