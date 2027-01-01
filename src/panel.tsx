// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { animateSpring, MOTION_TUNING, type SpringHandle } from "./motion/spring";
import { panelMotionFrame, panelProgress } from "./motion/panel-motion";
import { useTranslation } from "react-i18next";
import { Left, Right } from "@icon-park/react";
import { Tip } from "./components/tip";
import { advanceExpand } from "./panel-expand";

interface Props {
  side: "left" | "right";
  title?: string;
  defaultOpen?: boolean;
  /** 该值变化时自动展开面板（用于选中照片后弹出详情）; 手动收起后不强行展开 */
  autoOpenKey?: string;
  /** 进入有图片的文件夹时自动展开, 见 panel-expand.ts 三态:
   *  null=扫描中未定版, ""=定版无图片不弹, 路径=定版有图片展开一次。
   *  展开后手动收起尊重当次, 同文件夹刷新不强开, 换文件夹才再展开 */
  expandKey?: string | null;
  children: React.ReactNode;
}

const PANEL_W = 256;
const HANDLE_W = 24;

export function FloatingPanel({ side, title, defaultOpen = true, autoOpenKey, expandKey, children }: Props) {
  const { t } = useTranslation();
  const isLeft = side === "left";
  // 状态记住: 上次收/展跨重启保留; 首次用 defaultOpen。
  // autoOpenKey(选中照片弹详情)仍可临时展开, 不改写记住的偏好。
  const storageKey = `imagefilter-panel-${side}-open`;
  const [open, setOpenState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved === null ? defaultOpen : saved === "1";
    } catch {
      return defaultOpen;
    }
  });
  // 手动收起的尊重标记: 手动收起后选中照片不强行展开, 手动展开清除
  const userCollapsedRef = useRef(false);
  const setOpen = (v: boolean, remember = true) => {
    if (remember) userCollapsedRef.current = !v;
    setOpenState(v);
    if (remember) {
      try { localStorage.setItem(storageKey, v ? "1" : "0"); } catch { /* 隐私模式等: 记不住不报错 */ }
    }
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const handleBtnRef = useRef<HTMLButtonElement>(null);
  const springRef = useRef<SpringHandle | null>(null);
  // 收展动画期关子树 backdrop-blur(止血): 面板卡本身已是实底
  // bg-zinc-900, 但内容里若有毛玻璃徽标等, 宽度弹簧逐帧改布局
  // 时同样逐帧重采样; 落定恢复。
  const [animating, setAnimating] = useState(false);
  const widthRef = useRef(open ? PANEL_W : HANDLE_W);
  const firstRef = useRef(true);
  const initialOpen = useRef(open).current;

  useEffect(() => {
    // 选中照片展开, 除非用户刚手动收起过; 无选中不收起(进文件夹已展开)
    if (autoOpenKey && !userCollapsedRef.current) setOpen(true, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenKey]);

  // 上次自动展开的文件夹: 同文件夹刷新不重复展开(手动收起得尊重),
  // 经空文件夹定版后清掉, 再进有图文件夹仍展开。状态机见 panel-expand.ts
  const lastExpandedRef = useRef<string | null>(null);
  useEffect(() => {
    const r = advanceExpand(lastExpandedRef.current, expandKey);
    lastExpandedRef.current = r.lastExpanded;
    if (r.expand) {
      userCollapsedRef.current = false;
      setOpen(true, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandKey]);

  // 收展与查看器控制栏同一语言: 宽度弹簧(布局, 网格随之平滑让位
  // 不跳变) + 壳从边缘生长(位移+微缩放+圆角形变, 锚点在边缘侧)
  // + 内容交错浮现 + 收起把手在末段 materialize。可打断、速度连续;
  // inert/aria 按 open 立即切换(收起中途也不能 Tab 进去)。
  useLayoutEffect(() => {
    const root = rootRef.current;
    const content = contentRef.current;
    if (!root || !content) return;
    const dir = isLeft ? -1 : 1;
    const writeFrame = (w: number) => {
      const f = panelMotionFrame(panelProgress(w, HANDLE_W, PANEL_W));
      content.style.opacity = String(f.contentOpacity);
      content.style.transform =
        `translateX(${dir * (MOTION_TUNING.panelHideOffsetPx * (1 - f.shellOpacity) + f.contentOffsetPx)}px) scale(${f.shellScale})`;
      if (cardRef.current) {
        cardRef.current.style.borderRadius = `${f.radiusPx}px`;
      }
      // 阴影独立合成层随进度渐入/渐出: 只动 opacity(合成器活),
      // 不逐帧重绘大面积 blur, 也不在落定时突现(2027-01-01 用户报)
      if (shadowRef.current) {
        shadowRef.current.style.borderRadius = `${f.radiusPx}px`;
        shadowRef.current.style.opacity = String(f.shellOpacity);
      }
      const btn = handleBtnRef.current;
      if (btn) {
        btn.style.opacity = String(f.handleOpacity);
        btn.style.transform = `translateX(${dir * MOTION_TUNING.panelHideOffsetPx * (1 - f.handleOpacity)}px) scale(${f.handleScale})`;
        btn.style.pointerEvents = !open && f.handleOpacity > 0.5 ? "auto" : "none";
      }
    };
    if (firstRef.current) {
      firstRef.current = false;
      root.style.width = `${widthRef.current}px`;
      writeFrame(widthRef.current);
      return;
    }
    const target = open ? PANEL_W : HANDLE_W;
    const prev = springRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    setAnimating(true);
    springRef.current = animateSpring({
      from: [widthRef.current],
      to: [target],
      config: MOTION_TUNING.panelSpring,
      velocity,
      restEps: 0.05,
      onUpdate: ([w]) => {
        widthRef.current = w;
        root.style.width = `${Math.max(HANDLE_W, w)}px`;
        writeFrame(w);
      },
      onRest: () => {
        setAnimating(false);
        widthRef.current = target;
        root.style.width = `${target}px`;
        writeFrame(target);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => () => springRef.current?.stop(), []);

  return (
    <div ref={rootRef} className={`relative z-40 flex-shrink-0 self-stretch flex flex-col ${animating ? "motion-no-blur" : ""}`} style={{ width: initialOpen ? PANEL_W : HANDLE_W }}>
      <div className={`flex flex-1 min-h-0 overflow-hidden ${isLeft ? "justify-start" : "justify-end"}`}>
        <div
          ref={contentRef}
          className={`h-full w-64 p-3 ${open ? "" : "pointer-events-none"}`}
          style={{ opacity: initialOpen ? 1 : 0, transformOrigin: isLeft ? "0 50%" : "100% 50%" }}
          inert={!open}
          aria-hidden={!open}
        >
          <div className="relative h-full">
            <div ref={shadowRef} aria-hidden="true" className="absolute inset-0 shadow-lg shadow-black/40 will-change-[opacity]" style={{ borderRadius: 16, opacity: initialOpen ? 1 : 0 }} />
            <div ref={cardRef} className="h-full flex flex-col border border-hairline overflow-hidden relative z-20 transition-colors duration-200 bg-zinc-900" style={{ borderRadius: 16 }}>
            {/* Header with collapse button */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-divider flex-shrink-0">
              <span className="text-[11px] font-semibold text-zinc-400 tracking-[0.06em]">{title}</span>
              <Tip label={isLeft ? t("panel.collapseLeft") : t("panel.collapseRight")}>
              <button
                onClick={() => setOpen(false)}
                aria-expanded={open}
                className="w-6 h-6 flex items-center justify-center rounded-2xl hover:bg-zinc-800 text-muted-foreground hover:text-zinc-300 transition-all duration-200 active:scale-90"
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
      </div>
      {/* 收起把手常驻挂载: 随收展进度 materialize/退场, 不瞬时蹦出;
          展开态 opacity 0 + pointer-events none, 不挡网格 */}
      <Tip label={isLeft ? t("panel.expandLeft") : t("panel.expandRight")} className="absolute top-1/2 -translate-y-1/2 w-full h-10 flex items-center justify-center pointer-events-none">
      <button
        ref={handleBtnRef}
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-hidden={open}
        tabIndex={open ? -1 : 0}
        className={`w-full h-10 border border-hairline hover:bg-zinc-800 cursor-pointer flex items-center justify-center transition-colors duration-200 ${
          isLeft ? "right-0 rounded-r-2xl border-l-0" : "left-0 rounded-l-2xl border-r-0"
        } bg-zinc-900 shadow-lg shadow-black/30`}
        style={{ opacity: initialOpen ? 0 : 1, pointerEvents: initialOpen ? "none" : "auto" }}
      >
        {isLeft ? <Right theme="outline" size={14} strokeWidth={4} className="text-muted-foreground" /> : <Left theme="outline" size={14} strokeWidth={4} className="text-muted-foreground" />}
      </button>
      </Tip>
    </div>
  );
}
