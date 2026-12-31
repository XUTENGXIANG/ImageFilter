// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { animateSpring, type SpringHandle } from "./motion/spring";
import { clamp01 } from "./motion/geometry";
import { useTranslation } from "react-i18next";
import { Left, Right } from "@icon-park/react";
import { Tip } from "./components/tip";

interface Props {
  side: "left" | "right";
  title?: string;
  defaultOpen?: boolean;
  /** 该值变化时自动展开面板（用于选中照片后弹出详情） */
  autoOpenKey?: string;
  children: React.ReactNode;
}

export function FloatingPanel({ side, title, defaultOpen = true, autoOpenKey, children }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const isLeft = side === "left";
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<SpringHandle | null>(null);
  const widthRef = useRef(defaultOpen ? 256 : 24);
  const firstRef = useRef(true);
  const initialOpen = useRef(defaultOpen).current;

  useEffect(() => {
    if (autoOpenKey) setOpen(true);
  }, [autoOpenKey]);

  // 宽度弹簧(可打断): 256 <-> 24。内容 opacity 随宽度进度同步,
  // inert/aria 仍按 open 立即切换(收起动画中途也不能 Tab 进去)。
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content) return;
    if (firstRef.current) {
      firstRef.current = false;
      root.style.width = `${widthRef.current}px`;
      content.style.opacity = open ? "1" : "0";
      return;
    }
    const target = open ? 256 : 24;
    const prev = handleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    handleRef.current = animateSpring({
      from: [widthRef.current],
      to: [target],
      config: "gentle",
      velocity,
      restEps: 0.05,
      onUpdate: ([w]) => {
        widthRef.current = w;
        root.style.width = `${Math.max(24, w)}px`;
        content.style.opacity = String(clamp01((w - 24) / 180));
      },
      onRest: () => {
        widthRef.current = target;
        root.style.width = `${target}px`;
        content.style.opacity = open ? "1" : "0";
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => handleRef.current?.stop(), []);

  return (
    <div ref={rootRef} className="relative z-40 flex-shrink-0 self-stretch flex flex-col" style={{ width: initialOpen ? 256 : 24 }}>
      <div className={`flex flex-1 min-h-0 overflow-hidden ${isLeft ? "justify-start" : "justify-end"}`}>
        <div
          ref={contentRef}
          className={`h-full w-64 p-3 ${open ? "" : "pointer-events-none"}`}
          style={{ opacity: initialOpen ? 1 : 0 }}
          inert={!open}
          aria-hidden={!open}
        >
          <div className="h-full flex flex-col border border-hairline rounded-2xl overflow-hidden relative z-20 transition-colors duration-200 bg-zinc-900">
            {/* Header with collapse button */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-divider flex-shrink-0">
              <span className="text-[11px] font-semibold text-zinc-400 tracking-[0.06em]">{title}</span>
              <Tip label={isLeft ? t("panel.collapseLeft") : t("panel.collapseRight")}>
              <button
                onClick={() => setOpen(false)}
                className="w-6 h-6 flex items-center justify-center rounded-2xl hover:bg-zinc-800 text-zinc-600 hover:text-zinc-300 transition-colors"
              >
                {isLeft ? <Left theme="outline" size={14} strokeWidth={4} /> : <Right theme="outline" size={14} strokeWidth={4} />}
              </button>
              </Tip>
            </div>
            {/* Content */}
            <div className="flex-1 overflow-auto min-h-0 no-scrollbar">
              {children}
            </div>
          </div>
        </div>
      </div>
      {!open && (
        <Tip label={isLeft ? t("panel.expandLeft") : t("panel.expandRight")} className="absolute top-1/2 -translate-y-1/2 w-full h-10 flex items-center justify-center">
        <button
          onClick={() => setOpen(true)}
          className={`w-full h-10 border border-hairline hover:bg-zinc-800 cursor-pointer flex items-center justify-center transition-colors duration-200 ${
            isLeft ? "right-0 rounded-r-2xl border-l-0" : "left-0 rounded-l-2xl border-r-0"
          } bg-zinc-900`}
        >
          {isLeft ? <Right theme="outline" size={14} strokeWidth={4} className="text-zinc-500" /> : <Left theme="outline" size={14} strokeWidth={4} className="text-zinc-500" />}
        </button>
        </Tip>
      )}
    </div>
  );
}
