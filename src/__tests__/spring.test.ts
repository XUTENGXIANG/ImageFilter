// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 弹簧动效引擎测试: 随引擎自 if-editor 移植(见 src/motion/spring.ts 头注),
// 另补 Apple 区间校准与 animateSpring handle 语义两组。
import { describe, expect, it } from "vitest";
import {
  FrameRateMonitor,
  MOTION_TUNING,
  SPRING_PRESETS,
  Spring,
  VelocityTracker,
  animateSpring,
  decayVelocity,
  projectMomentum,
  rubberBand,
  rubberBandClamp,
  springFromResponse,
  springToResponse,
  velocityStretch,
} from "../motion/spring";

function run(s: Spring, seconds: number, dt = 1 / 60): number[] {
  const trail: number[] = [];
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    s.step(dt);
    trail.push(s.x);
  }
  return trail;
}

describe("弹簧预设校准(response/dampingRatio)", () => {
  it("gentle 近临界阻尼, snappy/stiff 微过冲档, bouncy 明显过冲档", () => {
    const g = springToResponse(SPRING_PRESETS.gentle);
    expect(g.dampingRatio).toBeGreaterThan(0.95);
    expect(g.dampingRatio).toBeLessThan(1.05);
    expect(g.responseSec).toBeCloseTo(0.48, 1);
    expect(springToResponse(SPRING_PRESETS.snappy).dampingRatio).toBeCloseTo(0.84, 1);
    expect(springToResponse(SPRING_PRESETS.bouncy).dampingRatio).toBeCloseTo(0.62, 1);
    expect(springToResponse(SPRING_PRESETS.stiff).responseSec).toBeCloseTo(0.28, 1);
  });

  it("response 换算往返一致(Apple move: ζ=1 response=0.4)", () => {
    const cfg = springFromResponse(0.4, 1);
    expect(cfg.stiffness).toBeCloseTo(246.7, 0);
    expect(cfg.damping).toBeCloseTo(31.4, 0);
    const back = springToResponse(cfg);
    expect(back.responseSec).toBeCloseTo(0.4, 5);
    expect(back.dampingRatio).toBeCloseTo(1, 5);
  });
});

describe("Spring 收敛与过冲", () => {
  it("gentle 收敛到目标且不过冲", () => {
    const s = new Spring(0, 100, SPRING_PRESETS.gentle);
    const trail = run(s, 2);
    expect(Math.max(...trail)).toBeLessThanOrEqual(100.01);
    expect(s.x).toBe(100);
    expect(s.atRest).toBe(true);
  });

  it("bouncy 过冲后收敛", () => {
    const s = new Spring(0, 100, SPRING_PRESETS.bouncy);
    const trail = run(s, 2);
    expect(Math.max(...trail)).toBeGreaterThan(103); // ζ=0.62 理论过冲约 8%
    expect(Math.max(...trail)).toBeLessThan(112);
    expect(s.x).toBe(100);
  });

  it("低帧(20fps)下 stiff 仍稳定收敛不发散", () => {
    const s = new Spring(0, 100, SPRING_PRESETS.stiff);
    const trail = run(s, 2, 1 / 20);
    expect(Math.max(...trail)).toBeLessThan(115);
    expect(s.x).toBe(100);
  });

  it("打断改目标: 位置与速度连续(无跳变无撞墙)", () => {
    const s = new Spring(0, 100, SPRING_PRESETS.snappy);
    run(s, 0.12);
    const xBefore = s.x;
    const vBefore = s.v;
    expect(vBefore).toBeGreaterThan(0);
    s.retarget(0); // 反向打断
    expect(s.x).toBe(xBefore);
    expect(s.v).toBe(vBefore);
    // 速度连续意味着先继续前进一小段再被拉回(物理惯性), 而非瞬间反向
    const trail = run(s, 0.05);
    expect(Math.max(...trail)).toBeGreaterThan(xBefore);
    run(s, 2);
    expect(s.x).toBe(0);
  });

  it("显式初速: 手势释放速度带入弹簧", () => {
    const still = new Spring(50, 0, SPRING_PRESETS.snappy, 0);
    const thrown = new Spring(50, 0, SPRING_PRESETS.snappy, -1600);
    const stillTrail = run(still, 0.15);
    const thrownTrail = run(thrown, 0.15);
    // 带初速的先冲过目标(过冲到负侧), 静止起步的还没到
    expect(Math.min(...thrownTrail)).toBeLessThan(-5);
    expect(Math.min(...stillTrail)).toBeGreaterThan(-5);
  });
});

describe("橡皮筋", () => {
  it("单调递增、斜率递减、渐近容器尺寸", () => {
    const d = 400;
    const ys = [0, 20, 50, 100, 200, 400, 1000, 5000].map((x) => rubberBand(x, d));
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    const slopes = ys.slice(1).map((y, i) => y - ys[i]);
    // 等距采样点斜率递减(前段采样间距不同, 只比后段等比段的边际)
    expect(rubberBand(110, d) - rubberBand(100, d)).toBeLessThan(
      rubberBand(20, d) - rubberBand(10, d),
    );
    expect(ys[ys.length - 1]).toBeLessThan(d);
    expect(slopes.length).toBeGreaterThan(0);
  });

  it("起步斜率约 c=0.55, 负向对称", () => {
    expect(rubberBand(1, 10000)).toBeCloseTo(0.55, 2);
    expect(rubberBand(-100, 400)).toBeCloseTo(-rubberBand(100, 400), 10);
    expect(rubberBand(0, 400)).toBe(0);
  });

  it("rubberBandClamp 界内原样、界外衰减", () => {
    expect(rubberBandClamp(50, 0, 100, 400)).toBe(50);
    const over = rubberBandClamp(200, 0, 100, 400);
    expect(over).toBeGreaterThan(100);
    expect(over).toBeLessThan(200);
    expect(rubberBandClamp(-100, 0, 100, 400)).toBeGreaterThan(-100);
  });
});

describe("惯性与动量投影", () => {
  it("投影距离 = v·τ, 衰减解析一致", () => {
    expect(projectMomentum(1000, 0.325)).toBeCloseTo(325, 5);
    // 数值积分衰减速度应逼近投影距离
    let v = 1000;
    let dist = 0;
    const dt = 1 / 240;
    for (let t = 0; t < 3; t += dt) {
      dist += v * dt;
      v = decayVelocity(v, dt, 0.325);
    }
    expect(Math.abs(dist - 325)).toBeLessThan(3); // 前向欧拉积分偏差
    expect(v).toBeLessThan(1);
  });

  it("速度拉伸 tanh 饱和", () => {
    expect(velocityStretch(0)).toBe(0);
    expect(velocityStretch(900)).toBeGreaterThan(0.2);
    expect(velocityStretch(100000)).toBeLessThanOrEqual(0.35);
  });
});

describe("VelocityTracker", () => {
  it("匀速移动估速准确", () => {
    const tr = new VelocityTracker();
    tr.reset(0, 0, 0);
    for (let i = 1; i <= 6; i++) tr.push(i * 10, i * 5, i * 16);
    const v = tr.velocity(96);
    expect(v.x).toBeCloseTo(625, -1);
    expect(v.y).toBeCloseTo(312, -1);
  });

  it("按住不动再松手无动量", () => {
    const tr = new VelocityTracker();
    tr.reset(0, 0, 0);
    tr.push(50, 0, 50);
    expect(tr.velocity(500)).toEqual({ x: 0, y: 0 });
  });
});

describe("预设落在 Apple 常规区间", () => {
  it("四档 response 在 0.25–0.55s、ζ 在 0.6–1.05", () => {
    // Apple 常规取法: move ζ=1.0/0.4s, drawer ζ=0.8/0.3s,
    // rotation ζ=0.8/0.4s; bouncy 是唯一故意更弹的一档(ζ≈0.62)。
    for (const cfg of Object.values(SPRING_PRESETS)) {
      const { responseSec, dampingRatio } = springToResponse(cfg);
      expect(responseSec).toBeGreaterThanOrEqual(0.25);
      expect(responseSec).toBeLessThanOrEqual(0.55);
      expect(dampingRatio).toBeGreaterThanOrEqual(0.6);
      expect(dampingRatio).toBeLessThanOrEqual(1.05);
    }
    // 带手势动量才允许的微过冲档: snappy/stiff 的 ζ 贴近 Apple 的 0.8
    for (const cfg of [SPRING_PRESETS.snappy, SPRING_PRESETS.stiff]) {
      const { dampingRatio } = springToResponse(cfg);
      expect(dampingRatio).toBeGreaterThanOrEqual(0.8);
      expect(dampingRatio).toBeLessThanOrEqual(0.9);
    }
  });

  it("极低帧(10fps)下四档都不发散", () => {
    for (const cfg of Object.values(SPRING_PRESETS)) {
      const s = new Spring(0, 100, cfg);
      const trail = run(s, 3, 1 / 10);
      expect(Math.max(...trail)).toBeLessThan(120);
      expect(Math.min(...trail)).toBeGreaterThan(-20);
      expect(s.x).toBe(100);
    }
  });
});

describe("animateSpring handle 语义(无 rAF 环境)", () => {
  it("首帧立即呈现 from 值, finish 跳到目标并触发 onRest", () => {
    const seen: number[][] = [];
    let rested = false;
    const h = animateSpring({
      from: [0, 10],
      to: [100, 20],
      config: "snappy",
      onUpdate: (v) => seen.push([...v]),
      onRest: () => {
        rested = true;
      },
    });
    expect(seen[0]).toEqual([0, 10]); // 不等下一帧
    expect(h.done).toBe(false);
    h.finish();
    expect(h.done).toBe(true);
    expect(h.value).toEqual([100, 20]);
    expect(seen[seen.length - 1]).toEqual([100, 20]);
    expect(rested).toBe(true);
  });

  it("stop 后 done, value 停在当前呈现值", () => {
    const h = animateSpring({
      from: [0],
      to: [100],
      config: SPRING_PRESETS.gentle,
      onUpdate: () => {},
    });
    h.stop();
    expect(h.done).toBe(true);
    expect(h.value).toEqual([0]);
  });
});

describe("FrameRateMonitor 低帧降级防锁死", () => {
  /** 以 dtMs 间隔喂 n 帧, 返回最后一帧时刻 */
  function feed(m: FrameRateMonitor, dtMs: number, n: number, startMs = 0): number {
    let now = startMs;
    for (let i = 0; i < n; i++) {
      now += dtMs;
      m.note(dtMs, now);
    }
    return now;
  }

  it("持续慢帧触发降级, 正常帧不触发", () => {
    const slow = new FrameRateMonitor();
    const t = feed(slow, 40, 60);
    expect(slow.isDegraded(t)).toBe(true);

    const fast = new FrameRateMonitor();
    const t2 = feed(fast, 16.7, 120);
    expect(fast.isDegraded(t2)).toBe(false);
  });

  it("墙钟过期: 降级后停跑超过 expiry 自动解除(不锁死)", () => {
    const m = new FrameRateMonitor();
    const t = feed(m, 40, 60);
    expect(m.isDegraded(t)).toBe(true);
    // decorative 全被跳过 → 调度器停转 → 没有新帧喂入。
    // 旧实现 EMA 冻住永远降级; 现在过期后探针动画可以真跑。
    expect(m.isDegraded(t + MOTION_TUNING.degradedExpiryMs + 1)).toBe(false);
  });

  it("频繁查询不推迟过期(查询不刷新帧时钟)", () => {
    const m = new FrameRateMonitor();
    const t = feed(m, 40, 60);
    for (let i = 1; i <= 10; i++) m.isDegraded(t + i * 100);
    expect(m.isDegraded(t + MOTION_TUNING.degradedExpiryMs + 1)).toBe(false);
  });

  it("EMA 时间衰减: 空闲未到过期也逐步恢复", () => {
    const m = new FrameRateMonitor();
    const t = feed(m, 40, 60);
    expect(m.isDegraded(t)).toBe(true);
    // 空闲 ~700ms(< expiry 1200): EMA 向 16.7 衰减跌破阈值
    expect(m.isDegraded(t + 700)).toBe(false);
  });

  it("过期后探针帧还慢会重新降级, 变快则保持恢复", () => {
    const m = new FrameRateMonitor();
    let t = feed(m, 40, 60);
    t += MOTION_TUNING.degradedExpiryMs + 100;
    expect(m.isDegraded(t)).toBe(false);
    t = feed(m, 40, 60, t); // 机器还是慢: 重新攒慢帧
    expect(m.isDegraded(t)).toBe(true);
    t = feed(m, 16.7, 60, t); // 恢复流畅: EMA 回落解除
    expect(m.isDegraded(t)).toBe(false);
  });

  it("切后台大间隔不算慢帧", () => {
    const m = new FrameRateMonitor();
    let t = feed(m, 16.7, 30);
    t += 5000;
    m.note(5000, t);
    expect(m.isDegraded(t)).toBe(false);
  });
});
