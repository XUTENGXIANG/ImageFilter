// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { useTranslation } from "react-i18next"

import { cn } from "@/lib/utils"
import { animateSpring, MOTION_TUNING } from "@/motion/spring"
import { growScale, lerp, clamp01, smoothstep } from "@/motion/geometry"

// 触发点捕获: 记录最近一次指针按下位置, 弹窗在 600ms 内打开就从
// 那个点生长(transform-origin 对准触发点), 程序化/键盘打开则中心生长。
// 不要求每个调用点透传 rect —— 设置/帮助/导出/历史自动受益。
let lastPointer: { x: number; y: number; t: number } | null = null
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (e) => {
    lastPointer = { x: e.clientX, y: e.clientY, t: performance.now() }
  }, true)
}
import { Button } from "@/components/ui/button"
import { Close } from "@icon-park/react"

function Dialog({ ...props }: DialogPrimitive.Root.Props) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-open:duration-200 data-closed:animate-out data-closed:fade-out-0 data-closed:duration-150",
        className
      )}
      {...props}
    />
  )
}

/** 弹窗宽度档位: 只管 sm 以上的 max-w 上限, 实际宽度仍由调用点的 w-[…] 定。
 *  此前壳上写死 sm:max-w-sm(384px), 调用点写 w-[460px] 也会被压回 384 ——
 *  7 个弹窗(帮助/LrC 进度/配对/同步/更新/XMP 询问/LrC 运行中)全中招,
 *  只有自己补了 sm:max-w-[…] 的才正常。现在统一走 size 档位,
 *  调用点不再各写一份 sm:max-w。min(…, calc(100%-2rem)) 保证窄窗不溢出。 */
const DIALOG_SIZES = {
  sm: "sm:max-w-[min(384px,calc(100%-2rem))]",
  md: "sm:max-w-[min(448px,calc(100%-2rem))]",
  lg: "sm:max-w-[min(512px,calc(100%-2rem))]",
  xl: "sm:max-w-[min(576px,calc(100%-2rem))]",
  "2xl": "sm:max-w-[min(672px,calc(100%-2rem))]",
  "3xl": "sm:max-w-[min(768px,calc(100%-2rem))]",
} as const

function DialogContent({
  className,
  children,
  showCloseButton = true,
  stagger = false,
  size = "sm",
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
  /** 内容交错浮现: 直接子块按序错峰上浮(设置/使用说明用) */
  stagger?: boolean
  /** 宽度上限档位(默认 sm=384px); w-[…] 超过 384 的调用点必须选对应档 */
  size?: keyof typeof DIALOG_SIZES
}) {
  const { t } = useTranslation();
  const popupRef = React.useRef<HTMLDivElement | null>(null);
  // 入场弹簧: 从触发点(或中心)生长。摘掉 tw-animate 的 animate-in ——
  // 它的 fill both 会压住内联 transform, 弹簧写了也看不见。
  // 出场保留 Base UI ending style 的 CSS 近似(退出时序是 Base UI 的
  // 风险点, 不为全弹簧退出冒险), 曲线换弹簧感过冲。
  // 注意 -translate-x/y-1/2 是 Tailwind v4 独立 translate 属性负责居中,
  // 弹簧 transform 只写 scale/上浮, 两者叠加不冲突。
  React.useLayoutEffect(() => {
    const el = popupRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (lastPointer && performance.now() - lastPointer.t < 600) {
      el.style.transformOrigin = `${lastPointer.x - rect.left}px ${lastPointer.y - rect.top}px`;
    } else {
      el.style.transformOrigin = "center";
    }
    // 交错子块开场查一次缓存, 不在弹簧每帧 querySelectorAll
    const blocks = stagger
      ? Array.from(el.querySelectorAll<HTMLElement>("[data-dialog-stagger]"))
      : [];
    const handle = animateSpring({
      from: [0],
      to: [1],
      config: "snappy",
      restEps: 0.001,
      onUpdate: ([p]) => {
        el.style.opacity = String(clamp01(p * 1.4));
        el.style.transform = `translateY(${lerp(MOTION_TUNING.dialogRisePx, 0, p)}px) scale(${growScale(p)})`;
        if (blocks.length > 0) {
          // 子块错峰: 第 i 块在进度 [i*step, i*step+0.55] 段浮现,
          // 与壳同一条弹簧曲线, 不是各自定时 —— 中途关闭也不串。
          blocks.forEach((b, i) => {
            const start = i * MOTION_TUNING.dialogStaggerStep;
            const q = smoothstep(p, start, start + 0.55);
            b.style.opacity = String(q);
            b.style.transform = `translateY(${MOTION_TUNING.dialogStaggerRisePx * (1 - q)}px)`;
          });
        }
      },
      onRest: () => {
        el.style.opacity = "";
        el.style.transform = "";
        blocks.forEach((b) => {
          b.style.opacity = "";
          b.style.transform = "";
        });
      },
    });
    return () => handle.stop();
  }, []);
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={popupRef}
        data-slot="dialog-content"
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl bg-popover p-4 text-sm text-popover-foreground shadow-2xl ring-1 ring-foreground/10 outline-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-closed:duration-200 data-closed:ease-[cubic-bezier(0.34,1.4,0.64,1)]",
          DIALOG_SIZES[size],
          className
        )}
        {...props}
      >
        {children}
        {/* 关闭按钮绝对定位右上角(top-2.5, icon-sm=size-7): 内容首行有
            右对齐控件的弹窗(设置页)靠自己的避让带让开它, 几何镜像在
            components/settings-layout.ts —— 改这里的位置/尺寸要同步那边。 */}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2.5 right-2.5 z-30"
                size="icon-sm"
              />
            }
          >
            <Close theme="outline" size={14} strokeWidth={4} />
            <span className="sr-only">{t("titlebar.close")}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-2xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-[15px] leading-snug font-semibold tracking-[-0.01em]",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-[13px] leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
