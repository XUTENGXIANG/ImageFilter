// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Down } from "@icon-park/react";
import { Tip } from "./tip";
import { CHROME_MATERIAL, CHROME_MATERIAL_HANDLE, CHROME_MATERIAL_HANDLE_SOLID, CHROME_MATERIAL_SOLID } from "./chrome-material";
import { Collapse } from "./collapse";
import { barChevronRotation, barHandleLabelKey, isBarBlankTarget } from "./bar-handle";
import { animateSpring, MOTION_TUNING, type SpringHandle } from "../motion/spring";

interface Props {
  align: "top" | "bottom";
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}

/**
 * 上/下导航栏(顶工具栏 / 底导入栏)收展壳。2026-12-31 重设计:
 *
 * 旧方式: 栏外侧常驻一个独立圆形按钮(底栏展开收起都靠它, 顶栏展开态
 * 还在栏内另塞一个箭头), 与栏没有视觉关系, 收起后一个圆钮飘在网格上。
 *
 * 新方式 —— 把手长在栏自己的外边缘上:
 *  · 展开态: 把手是嵌在栏外边缘线正中的细胶囊抓握条(半嵌进边框),
 *    像抽屉拉手, 一眼知道「拉这里收起」;
 *  · 收起态: 栏缩没, 只剩把手仍在同一条边缘的正中原位(不画横贯细线),
 *    点它原地把栏长回来 —— 收/展是同一个把手、同一位置, 不用找;
 *  · 悬停/键盘聚焦把手时胶囊横向生长、箭头提亮(形变说 affordance);
 *  · 双击栏内空白处也可收展(控件上双击不触发, 见 isBarBlankTarget);
 *  · 动画与查看器控制栏同一语言: Collapse 高度弹簧从边缘生长/收缩,
 *    内容交错浮现, 把手箭头同一图标旋转形变, 全程可打断。
 */
export function CollapsibleBar({ align, expanded, onToggle, children }: Props) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const growRef = useRef<SpringHandle | null>(null);
  // 收展动画期关 backdrop-blur 切实底(止血), 落定恢复毛玻璃
  const [animating, setAnimating] = useState(false);
  const growValRef = useRef(1);

  // 把自身高度写成 CSS 变量供网格内边距用(浮栏盖住网格, 首末行要能滚出来)。
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const varName = align === "top" ? "--top-bar-h" : "--bottom-bar-h";
    const write = () => {
      document.documentElement.style.setProperty(varName, `${el.getBoundingClientRect().height}px`);
    };
    write();
    const ro = new ResizeObserver(write);
    ro.observe(el);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty(varName);
    };
  }, [align]);

  useEffect(() => () => growRef.current?.stop(), []);

  // 把手悬停生长: 弹簧驱动 scaleX, 离开弹回; 中途反悔继承速度
  const setHandleGrow = (hover: boolean) => {
    const el = handleRef.current;
    if (!el) return;
    const target = hover ? MOTION_TUNING.barHandleHoverScaleX : 1;
    const prev = growRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    growRef.current = animateSpring({
      from: [growValRef.current],
      to: [target],
      config: MOTION_TUNING.barHandleSpring,
      velocity,
      restEps: 0.001,
      onUpdate: ([v]) => {
        growValRef.current = v;
        el.style.transform = `scaleX(${v})`;
      },
    });
  };

  const isTop = align === "top";
  return (
    <div
      ref={rootRef}
      className={`relative z-40 flex flex-shrink-0 px-3 ${isTop ? "pt-2" : "pb-2"} ${animating ? "motion-no-blur" : ""}`}
      onDoubleClick={(e) => {
        if (isBarBlankTarget(e.target)) onToggle();
      }}
    >
      <div
        className="relative flex-1"
        style={expanded ? undefined : { minHeight: MOTION_TUNING.barHandleH }}
      >
        {/* bleed 给栏的 shadow 留出血区: 不留的话 Collapse 的
            overflow-hidden 把阴影齐边裁掉, 圆角处露直角缺口。
            bleed 必须盖住阴影的完整扩散(偏移+模糊-收缩), 否则阴影
            在出血区边缘被裁成一条横贯的明暗断层(2027-01-01 用户截图);
            阴影与把手同一套柔和参数, 衔接处融为一体。 */}
        <Collapse open={expanded} durationMs={300} origin={align} bleed={28} onAnimatingChange={setAnimating}>
          <div className={`rounded-2xl overflow-hidden transition-colors duration-200 ${animating ? CHROME_MATERIAL_SOLID : CHROME_MATERIAL}`}>
            {children}
          </div>
        </Collapse>

        {/* 边缘把手: 嵌在栏外边缘线正中。展开态半嵌进栏边框,
            收起态单独留在原位 —— 同一位置, 眼睛不用找。 */}
        <Tip
          label={t(barHandleLabelKey(align, expanded))}
          // 居中写在 Tip 包裹层上(-translate-x-1/2), 不是按钮上:
          // tooltip 锚点量的是包裹层 rect, 只移按钮会让提示偏半个把手宽。
          className={`absolute left-1/2 z-10 -translate-x-1/2 ${expanded ? "" : "top-0"}`}
          // 展开态半嵌进栏边框: 偏移 = 把手高的一半, 跟调参走不写死
          style={expanded ? (isTop ? { bottom: -MOTION_TUNING.barHandleH / 2 } : { top: -MOTION_TUNING.barHandleH / 2 }) : undefined}
        >
          <button
            ref={handleRef}
            type="button"
            onClick={onToggle}
            onMouseEnter={() => setHandleGrow(true)}
            onMouseLeave={() => setHandleGrow(false)}
            onFocus={() => setHandleGrow(true)}
            onBlur={() => setHandleGrow(false)}
            aria-expanded={expanded}
            aria-label={t(barHandleLabelKey(align, expanded))}
            className={`flex items-center justify-center rounded-full text-muted-foreground ${animating ? CHROME_MATERIAL_HANDLE_SOLID : CHROME_MATERIAL_HANDLE} transition-colors duration-150 hover:text-zinc-200 hover:bg-zinc-800/80 focus-ring`}
            style={{
              width: MOTION_TUNING.barHandleW,
              height: MOTION_TUNING.barHandleH,
              transform: "scaleX(1)",
            }}
          >
            <span
              aria-hidden="true"
              className="chevron-rotate flex items-center justify-center"
              style={{
                transform: `rotate(${barChevronRotation(align, expanded)}deg)`,
              }}
            >
              <Down theme="outline" size={12} strokeWidth={4} />
            </span>
          </button>
        </Tip>
      </div>
    </div>
  );
}
