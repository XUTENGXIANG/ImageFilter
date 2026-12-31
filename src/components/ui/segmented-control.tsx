// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useLayoutEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { animateSpring, type SpringHandle } from "@/motion/spring";
import { edgeSpringConfigs, type Rect } from "@/motion/geometry";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** sm = 更紧凑（LRC 那一行），md = 默认设置行 */
  size?: "sm" | "md";
  /** 分段控件右侧的附加动作（例如 LRC 的「重新检测」） */
  trailing?: ReactNode;
  className?: string;
}

/**
 * 分段控件：语言 / 标签修饰键 / XMP 模式 / Lightroom 模式共用。
 *
 * 选中胶囊是单个覆盖层, 四边弹簧(前导 stiff/后随 gentle)在选项间
 * 流动拉伸 —— 与网格选中框同一套 morph 语言。文字颜色过渡跟随,
 * 按钮本身透明底, focus ring 在胶囊之上。
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  trailing,
  className,
}: SegmentedControlProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<SpringHandle | null>(null);
  const presentRef = useRef<Rect | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const capsule = capsuleRef.current;
    if (!root || !capsule) return;
    const selected = root.querySelector<HTMLElement>(`[data-segment="${CSS.escape(value)}"]`);
    if (!selected) return;
    const rect: Rect = {
      x: selected.offsetLeft,
      y: selected.offsetTop,
      w: selected.offsetWidth,
      h: selected.offsetHeight,
    };
    const write = (r: Rect) => {
      presentRef.current = r;
      capsule.style.transform = `translate(${r.x}px, ${r.y}px)`;
      capsule.style.width = `${Math.max(0, r.w)}px`;
      capsule.style.height = `${Math.max(0, r.h)}px`;
      capsule.style.opacity = "1";
    };
    const present = presentRef.current;
    if (!present) {
      write(rect);
      return;
    }
    if (Math.abs(present.x - rect.x) < 0.5 && Math.abs(present.w - rect.w) < 0.5) {
      write(rect);
      return;
    }
    const prev = handleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0, 0, 0, 0];
    prev?.stop();
    handleRef.current = animateSpring({
      from: [present.x, present.y, present.x + present.w, present.y + present.h],
      to: [rect.x, rect.y, rect.x + rect.w, rect.y + rect.h],
      config: edgeSpringConfigs(present, rect),
      velocity,
      restEps: 0.05,
      onUpdate: ([l, t, r, b]) => write({ x: l, y: t, w: r - l, h: b - t }),
      onRest: () => write(rect),
    });
  }, [value, options]);

  // 容器尺寸变化(窗口缩放/字体加载): 胶囊瞬时贴合, 不滞后
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(() => {
      const capsule = capsuleRef.current;
      const selected = root.querySelector<HTMLElement>("[data-segment][data-selected='true']");
      if (!capsule || !selected) return;
      handleRef.current?.stop();
      const rect: Rect = {
        x: selected.offsetLeft, y: selected.offsetTop,
        w: selected.offsetWidth, h: selected.offsetHeight,
      };
      presentRef.current = rect;
      capsule.style.transform = `translate(${rect.x}px, ${rect.y}px)`;
      capsule.style.width = `${rect.w}px`;
      capsule.style.height = `${rect.h}px`;
    });
    ro.observe(root);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={rootRef} className={cn("relative flex rounded-2xl border border-border overflow-hidden text-sm", className)}>
      <span
        ref={capsuleRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 rounded-2xl bg-foreground"
        style={{ opacity: 0, width: 0, height: 0 }}
      />
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            data-segment={option.value}
            data-selected={selected}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={cn(
              size === "sm" ? "px-3 py-1" : "px-3 py-1.5",
              "relative z-10 transition-colors duration-200 focus-ring",
              option.disabled
                ? "text-muted-foreground/50 cursor-not-allowed"
                : selected
                  ? "text-background font-semibold"
                  : "hover:bg-muted/60 text-muted-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
      {trailing}
    </div>
  );
}
