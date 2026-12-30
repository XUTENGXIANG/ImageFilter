// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef } from "react";
import { animateSpring, type SpringHandle } from "@/motion/spring";

/**
 * 设置面板开关（胶囊形 Switch）。
 * 旋钮位置+拉伸由弹簧全权接管(transform 直写): 按住时旋钮朝切换
 * 方向拉伸(iOS 开关同款液态感), 松开/切换时 snappy 滑过去并回弹。
 * 旧的 translate-x-4 是 Tailwind v4 独立 translate 属性, 会与弹簧
 * transform 叠加, 已摘除。
 */
export function Toggle({
  checked,
  onChange,
  disabled,
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
}) {
  const knobRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<SpringHandle | null>(null);
  const presentRef = useRef({ x: checked ? 16 : 0, stretch: 1 });
  const pressedRef = useRef(false);
  const firstRef = useRef(true);
  // 初始 transform 必须是常量 prop: 随 checked 变的话 React 会在弹簧
  // 起跑前把旋钮瞬移到终点, 弹簧就白跑了。之后全由直写接管。
  const initialX = useRef(checked ? 16 : 0).current;

  const springTo = (x: number, stretch: number) => {
    const knob = knobRef.current;
    if (!knob) return;
    const prev = handleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0, 0];
    prev?.stop();
    handleRef.current = animateSpring({
      from: [presentRef.current.x, presentRef.current.stretch],
      to: [x, stretch],
      config: "snappy",
      velocity,
      restEps: 0.001,
      onUpdate: ([px, ps]) => {
        presentRef.current = { x: px, stretch: ps };
        knob.style.transform = `translateX(${px}px) scaleX(${ps})`;
      },
    });
  };

  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      presentRef.current.x = checked ? 16 : 0;
      return;
    }
    springTo(checked ? 16 : 0, pressedRef.current ? 1.3 : 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checked]);

  useEffect(() => () => handleRef.current?.stop(), []);

  const press = (down: boolean) => {
    if (disabled) return;
    pressedRef.current = down;
    springTo(checked ? 16 : 0, down ? 1.3 : 1);
  };

  return (
    <button
      type="button"
      onClick={onChange}
      disabled={disabled}
      aria-pressed={checked}
      onPointerDown={() => press(true)}
      onPointerUp={() => press(false)}
      onPointerLeave={() => { if (pressedRef.current) press(false); }}
      className={`mt-0.5 w-10 h-6 rounded-full relative shrink-0 transition-colors focus-ring ${
        checked ? "bg-brand" : "bg-muted"
      } disabled:opacity-50 disabled:cursor-not-allowed`}
    >
      <span
        ref={knobRef}
        className="absolute left-0.5 top-0.5 w-5 h-5 rounded-full bg-white shadow"
        style={{
          transform: `translateX(${initialX}px)`,
          transformOrigin: checked ? "right center" : "left center",
        }}
      />
    </button>
  );
}
