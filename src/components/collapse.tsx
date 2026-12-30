// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { animateSpring, type SpringHandle } from "../motion/spring";
import { clamp01 } from "../motion/geometry";

/**
 * 就地展开 / 收起的内容块。高度实测后弹簧驱动(可打断、速度连续),
 * 替代旧 grid-template-rows 定时过渡 —— grid-rows 无法被弹簧驱动,
 * 且内容高度变化时它只能按比例猜。
 *
 * **内容常驻挂载**: 高度测量需要它。代价是收起时它仍在 DOM 里,
 * 所以必须 `inert` + `aria-hidden`, 否则收起的表单控件会漏进
 * Tab 顺序与无障碍树 —— 这与文件夹树子树是同一个坑。
 * 展开落定后高度切回 auto, 内容自己长高(列表变长)不被旧高度锁住。
 */
export function Collapse({
  open,
  /** 内层容器的类。给 padding / 间距这类"展开态才想要"的东西用。 */
  className = "",
  /** 旧定时过渡的时长参数: 现在只用来选弹簧档位(>=300 gentle, 否则 snappy) */
  durationMs = 200,
  children,
}: {
  open: boolean;
  className?: string;
  durationMs?: number;
  children: ReactNode;
}) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<SpringHandle | null>(null);
  const heightRef = useRef<number | null>(null);
  const firstRef = useRef(true);
  // 初始样式必须是常量 prop, 随 open 变会被 React 瞬时写到终点压掉弹簧
  const initialOpen = useRef(open).current;

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    if (firstRef.current) {
      firstRef.current = false;
      outer.style.height = open ? "auto" : "0px";
      inner.style.opacity = open ? "1" : "0";
      heightRef.current = open ? inner.scrollHeight : 0;
      return;
    }
    const target = open ? inner.scrollHeight : 0;
    const prev = handleRef.current;
    // 无在跑弹簧时以当前实测高度为起点(展开态 height:auto, 内容可能已长高)
    const from = prev && !prev.done ? (heightRef.current ?? outer.clientHeight) : outer.clientHeight;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    handleRef.current = animateSpring({
      from: [from],
      to: [target],
      config: durationMs >= 300 ? "gentle" : "snappy",
      velocity,
      restEps: 0.05,
      onUpdate: ([h]) => {
        heightRef.current = h;
        outer.style.height = `${Math.max(0, h)}px`;
        inner.style.opacity = String(target > 0 ? clamp01(h / Math.max(1, target)) : clamp01(h / 40));
      },
      onRest: () => {
        heightRef.current = target;
        outer.style.height = open ? "auto" : "0px";
        inner.style.opacity = open ? "1" : "0";
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => handleRef.current?.stop(), []);

  return (
    <div ref={outerRef} className="overflow-hidden" style={{ height: initialOpen ? "auto" : 0 }}>
      <div
        ref={innerRef}
        inert={!open}
        aria-hidden={!open}
        style={{ opacity: initialOpen ? 1 : 0 }}
      >
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}
