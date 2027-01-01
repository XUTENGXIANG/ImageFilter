// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { memo, useEffect, useRef, useState } from "react";
import { materializeElement, popElement, useOnChange } from "../motion/dom";
import { useTranslation } from "react-i18next";
import { Check, Movie, PictureOne, Star } from "@icon-park/react";
import { formatBytes } from "../lib/format";
import type { ScannedPhoto } from "../types";

/** 从文件名取扩展名标签 (dng→DNG, jpg→JPG, png→PNG...) */
function formatBadge(fileName: string): string {
  const ext = fileName.split(".").pop()?.toUpperCase() || "";
  return ext || "?";
}

/** 徽章色调 — 语义化取值, 具体颜色由 CSS 的 .badge-glass[data-tone] 决定,
 *  调用点不再拼 Tailwind 类名(材质/配色集中在 index.css 的令牌层)。 */
export type BadgeTone = "raw" | "jpg" | "video" | "blurry" | "over" | "under" | "dup" | "best";

/** 照片卡片徽章。材质=毛玻璃, 见 index.css 的 .badge-glass(含 alpha 的实测依据)。 */
function Badge({ tone, label, pop = false }: { tone: BadgeTone; label: string; pop?: boolean }) {
  // 问题徽标是分析流式到达时新挂载的: materialize 弹入告知"刚发现"。
  // 类型徽标常驻不弹。materializeElement 自带预算+decorative 降级,
  // 批量到达时超出预算的直接静态出现, 不 churn 毛玻璃合成层。
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (pop) materializeElement(ref.current);
    // 只在挂载时播一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <span
      ref={ref}
      className="badge-glass inline-block text-[9px] leading-none tracking-[0.04em] px-1.5 py-1 rounded font-semibold"
      data-tone={tone}
    >
      {label}
    </span>
  );
}

/** 照片类型徽标 — 三种互斥状态折叠为单一逻辑 */
function TypeBadge({ photo }: { photo: ScannedPhoto }) {
  const { t } = useTranslation();
  if (photo.isVideo) return <Badge tone="video" label={t("grid.video")} />;
  return <Badge tone={photo.isRaw ? "raw" : "jpg"} label={formatBadge(photo.fileName)} />;
}

export const PhotoCard = memo(function PhotoCard({
  photo,
  thumbnail,
  thumbnailFailed,
  onRetryThumb,
  isSelected,
  isChecked,
  selectionActive,
  isFocused,
  fit,
  analysis,
  rating,
  onActivate,
  onToggleDirect,
  onOpen,
  onFocusCard,
  onRate,
  onContextMenu,
}: {
  photo: ScannedPhoto;
  thumbnail?: string;
  /** 缩略图生成失败: 显示失败态可点重试, 不是永久黑块 */
  thumbnailFailed?: boolean;
  onRetryThumb?: () => void | Promise<unknown>;
  isSelected: boolean;
  isChecked: boolean;
  /** 任意一张被勾选后进入"选择模式": 所有卡片的勾选框常显 */
  selectionActive: boolean;
  /** roving tabindex: 当前应成为 Tab 落点的那张 */
  isFocused: boolean;
  /** fit = 完整构图(默认); fill = 填满方形格子 */
  fit: "fit" | "fill";
  analysis?: { isBlurry?: boolean; isOverexposed?: boolean; isUnderexposed?: boolean; isBestInGroup?: boolean; duplicateGroup?: number | null };
  rating?: number;
  onActivate: (mods: { ctrlKey: boolean; shiftKey: boolean }) => void;
  onToggleDirect: () => void;
  onOpen: (rect: { x: number; y: number; w: number; h: number; aspect?: number }) => void;
  onFocusCard: () => void;
  onRate?: (stars: number) => void;
  onContextMenu?: () => void;
}) {
  const { t } = useTranslation();
  // 图片 URL 在手但加载失败(缓存坏图/asset 被拒): 进失败态可点重试,
  // 不能留一张 opacity:0 的空白卡。记失败的 src, 换图自动恢复尝试。
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imgFailed = !!thumbnail && failedSrc === thumbnail;
  const showFailed = thumbnailFailed || imgFailed;

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const img = e.currentTarget.querySelector("img");
    const aspect = img && img.naturalWidth ? img.naturalWidth / img.naturalHeight : undefined;
    onOpen({ x: r.x, y: r.y, w: r.width, h: r.height, aspect });
  };

  // ── 微交互(只在用户在场的变化时播, 首次挂载不播) ──
  const checkRef = useRef<HTMLSpanElement>(null);
  const checkMarkRef = useRef<HTMLSpanElement>(null);
  const starRowRef = useRef<HTMLDivElement>(null);
  useOnChange(isChecked, (_prev, next) => {
    popElement(checkRef.current, next ? 1 : 0.6);
    if (next) materializeElement(checkMarkRef.current, 0.3);
  });
  useOnChange(rating ?? 0, (prev, next) => {
    if (next <= prev) return;
    // 逐颗弹跳: 只弹新亮起的那几颗
    const stars = starRowRef.current?.querySelectorAll<HTMLElement>("[data-star]");
    stars?.forEach((el, i) => {
      if (i >= prev && i < next) window.setTimeout(() => popElement(el), (i - prev) * 35);
    });
  });

  // 勾选框可见性: 已勾选 > 选择模式 > hover / 键盘焦点
  const checkVisibility = isChecked
    ? "opacity-100"
    : selectionActive
      ? "opacity-80"
      : "opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto";

  // 选中框由 App 的覆盖层四边弹簧 morph 承担(单个 DOM 在格子间流动),
  // 卡片自己只留发丝线+辉光, 不双框。isSelected 仍决定辉光。
  return (
    <div
      data-photo-path={photo.path}
      role="button"
      tabIndex={isFocused ? 0 : -1}
      aria-label={photo.fileName}
      aria-pressed={isChecked}
      onClick={(e) => onActivate({ ctrlKey: e.ctrlKey, shiftKey: e.shiftKey })}
      onDoubleClick={handleDoubleClick}
      onContextMenu={onContextMenu}
      onFocus={onFocusCard}
      className={`group focus-ring relative aspect-square rounded-lg overflow-hidden cursor-pointer bg-zinc-900 ${
        isSelected
          ? "ring-1 ring-black/10 dark:ring-white/10"
          : "ring-1 ring-black/10 dark:ring-white/10"
      }`}
    >
      {thumbnail && !imgFailed ? (
        <img
          src={thumbnail}
          alt={photo.fileName}
          className={`w-full h-full ${fit === "fill" ? "object-cover" : "object-contain"}`}
          loading="lazy"
          onError={() => setFailedSrc(thumbnail)}
          ref={(el) => {
            if (!el) return;
            // 已缓存秒显的不播; 真正等到加载的淡入微缩放。
            // 不常驻 will-change, 弹簧静止后内联样式被清掉。
            // dataset 标记防 ref 每次渲染重跑时把已显示的图再藏回去。
            if (el.complete) {
              if (el.naturalWidth === 0) setFailedSrc(thumbnail);
              return;
            }
            if (el.dataset.thumbEntering) return;
            el.dataset.thumbEntering = "1";
            el.style.opacity = "0";
            el.onload = () => materializeElement(el, 0.985);
          }}
        />
      ) : (
        <div className="w-full h-full bg-zinc-800/50 flex flex-col items-center justify-center gap-1.5 px-2">
          {photo.isVideo
            ? <Movie theme="outline" size={20} strokeWidth={4} className="opacity-35" />
            : <PictureOne theme="outline" size={20} strokeWidth={4} className={`opacity-35 ${showFailed ? "" : "animate-pulse"}`} />}
          {showFailed && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => { e.stopPropagation(); void Promise.resolve(onRetryThumb?.()).then(() => setFailedSrc(null)); }}
              onDoubleClick={(e) => e.stopPropagation()}
              className="text-[10px] leading-tight text-zinc-400 hover:text-zinc-200 underline underline-offset-2 text-center"
            >{t("grid.thumbFailed")}</button>
          )}
        </div>
      )}
      {/* 勾选是卡片的鼠标快捷方式; 键盘用 Space。aria-hidden + 非按钮元素,
          避免在 role=button 的卡片里再嵌一个可聚焦控件。 */}
      <span
        ref={checkRef}
        aria-hidden="true"
        data-checked={isChecked}
        onClick={(e) => { e.stopPropagation(); onToggleDirect(); }}
        onDoubleClick={(e) => e.stopPropagation()}
        className={`photo-check hit-24 absolute top-1.5 right-1.5 w-5 h-5 rounded border-2 flex items-center justify-center transition-opacity z-10 ${
          isChecked
            ? "bg-brand-solid border-brand-solid text-on-brand-solid"
            : "border-zinc-400 bg-black/40"
        } ${checkVisibility}`}
      >
        <span ref={checkMarkRef} className="inline-flex" style={{ opacity: isChecked ? 1 : 0 }}><Check theme="outline" size={12} strokeWidth={5} /></span>
      </span>
      <div className="absolute top-1.5 left-1.5 flex flex-wrap gap-1 max-w-[calc(100%-2.75rem)]">
        <TypeBadge photo={photo} />
        {analysis?.isBlurry && <Badge pop tone="blurry" label={t("grid.blurry")} />}
        {analysis?.isOverexposed && <Badge pop tone="over" label={t("grid.overexposed")} />}
        {analysis?.isUnderexposed && <Badge pop tone="under" label={t("grid.underexposed")} />}
        {analysis?.duplicateGroup != null && !analysis?.isBestInGroup && <Badge pop tone="dup" label={t("grid.duplicate")} />}
        {analysis?.isBestInGroup && <Badge pop tone="best" label={t("grid.best")} />}
      </div>
      {(rating ?? 0) > 0 && (
        <div ref={starRowRef} className="absolute bottom-1.5 right-1.5 flex gap-px text-warning">
          {Array.from({ length: rating ?? 0 }, (_, i) => (
            <span key={i} data-star className="inline-flex"><Star theme="filled" size={12} strokeWidth={4} /></span>
          ))}
        </div>
      )}
      <div className="absolute bottom-0 inset-x-0 hover-overlay px-1.5 pb-1.5 pt-6 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity">
        <p className="text-[11px] font-medium truncate min-w-0 leading-snug" title={photo.fileName}>{photo.fileName}</p>
        <p className="hover-meta text-[10px] tabular-nums">{formatBytes(photo.fileSize)}</p>
        {/* 星级是鼠标快捷方式; 键盘用 1-5(全局快捷键), 所以这排按钮不进 Tab 序,
            也不让它们抢走卡片焦点。h-7 把命中高度补到 28px, 宽度按卡片均分。 */}
        {onRate && (
          <div className="flex gap-0.5 mt-0.5" aria-hidden="true">
            {[1,2,3,4,5].map((s) => (
              <button key={s}
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => { e.stopPropagation(); onRate(s); }}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`h-7 flex-1 min-w-0 flex items-center justify-center ${(rating ?? 0) >= s ? "text-warning" : "text-white/40 hover:text-warning"}`}
              ><Star theme={(rating ?? 0) >= s ? "filled" : "outline"} size={14} strokeWidth={4} /></button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
