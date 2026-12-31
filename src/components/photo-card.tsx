// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { memo, useEffect, useRef } from "react";
import { materializeElement, popElement, useOnChange } from "../motion/dom";
import { useTranslation } from "react-i18next";
import { Movie, PictureOne } from "@icon-park/react";
import { formatBytes } from "../lib/format";
import type { ScannedPhoto } from "../types";
import { LABEL_BG, type Label } from "../labels";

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
      className="badge-glass inline-block text-[9px] px-1.5 py-0.5 rounded font-medium"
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
  isSelected,
  isChecked,
  selectionActive,
  isFocused,
  fit,
  analysis,
  rating,
  label,
  onActivate,
  onToggleDirect,
  onOpen,
  onFocusCard,
  onRate,
  onContextMenu,
}: {
  photo: ScannedPhoto;
  thumbnail?: string;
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
  label?: Label;
  onActivate: (mods: { ctrlKey: boolean; shiftKey: boolean }) => void;
  onToggleDirect: () => void;
  onOpen: (rect: { x: number; y: number; w: number; h: number; aspect?: number }) => void;
  onFocusCard: () => void;
  onRate?: (stars: number) => void;
  onContextMenu?: () => void;
}) {
  const { t } = useTranslation();

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const img = e.currentTarget.querySelector("img");
    const aspect = img && img.naturalWidth ? img.naturalWidth / img.naturalHeight : undefined;
    onOpen({ x: r.x, y: r.y, w: r.width, h: r.height, aspect });
  };

  // ── 微交互(只在用户在场的变化时播, 首次挂载不播) ──
  const checkRef = useRef<HTMLSpanElement>(null);
  const checkMarkRef = useRef<HTMLSpanElement>(null);
  const labelDotRef = useRef<HTMLSpanElement>(null);
  const starRowRef = useRef<HTMLDivElement>(null);
  useOnChange(isChecked, (_prev, next) => {
    popElement(checkRef.current, next ? 1 : 0.6);
    if (next) materializeElement(checkMarkRef.current, 0.3);
  });
  useOnChange(label, (_prev, next) => {
    if (next) materializeElement(labelDotRef.current, 0.3);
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
      : "opacity-0 group-hover:opacity-100 group-focus:opacity-100";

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
      className={`group focus-ring relative aspect-square rounded-lg overflow-hidden cursor-pointer bg-zinc-900 transition-shadow ${
        isSelected
          ? "ring-1 ring-black/10 dark:ring-white/10 shadow-lg shadow-brand/20"
          : "ring-1 ring-black/10 dark:ring-white/10"
      }`}
    >
      {thumbnail ? (
        <img
          src={thumbnail}
          alt={photo.fileName}
          className={`w-full h-full ${fit === "fill" ? "object-cover" : "object-contain"}`}
          loading="lazy"
          ref={(el) => {
            // 已缓存秒显的不播; 真正等到加载的淡入微缩放。
            // 不常驻 will-change, 弹簧静止后内联样式被清掉。
            if (el && !el.complete) {
              el.style.opacity = "0";
              el.onload = () => materializeElement(el, 0.985);
            }
          }}
        />
      ) : (
        <div className="w-full h-full bg-zinc-800/50 flex items-center justify-center">
          {photo.isVideo
            ? <Movie theme="filled" size="20" className="opacity-40" />
            : <PictureOne theme="filled" size="20" className="opacity-40" />}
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
        <span ref={checkMarkRef} className="text-[10px] font-bold inline-block" style={{ opacity: isChecked ? 1 : 0 }}>✓</span>
      </span>
      <div className="absolute top-1.5 left-1.5 flex gap-1">
        <TypeBadge photo={photo} />
        {analysis?.isBlurry && <Badge pop tone="blurry" label={t("grid.blurry")} />}
        {analysis?.isOverexposed && <Badge pop tone="over" label={t("grid.overexposed")} />}
        {analysis?.isUnderexposed && <Badge pop tone="under" label={t("grid.underexposed")} />}
        {analysis?.duplicateGroup != null && !analysis?.isBestInGroup && <Badge pop tone="dup" label={t("grid.duplicate")} />}
        {analysis?.isBestInGroup && <Badge pop tone="best" label={t("grid.best")} />}
        {/* Phase 4: 颜色标签 —— **只读**展示(卡片不新增可点区域: 免得又多一个
            "点了会不会勾选"的交互面)。鼠标入口是右键"颜色标签"子菜单,
            键盘是 Ctrl/Alt + 1-5(修饰键在设置里选)。用圆点而不是图标/文字:
            五种颜色本身就是信息, 这里也不适合挂 tooltip(卡片是 overflow-hidden)。 */}
        {label && (
          <span ref={labelDotRef} className={`inline-block w-3 h-3 mt-[3px] rounded-full border border-white/60 shadow ${LABEL_BG[label]}`} />
        )}
      </div>
      {(rating ?? 0) > 0 && (
        <div ref={starRowRef} className="absolute bottom-1.5 right-1.5 text-[10px] text-amber-400">
          {Array.from({ length: rating ?? 0 }, (_, i) => (
            <span key={i} data-star className="inline-block">★</span>
          ))}
        </div>
      )}
      <div className="absolute bottom-0 inset-x-0 hover-overlay px-1.5 pb-1.5 pt-6 opacity-0 group-hover:opacity-100 transition-opacity">
        <p className="text-[10px] text-zinc-200 truncate leading-tight">{photo.fileName}</p>
        <p className="text-[9px] text-zinc-400">{formatBytes(photo.fileSize)}</p>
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
                className={`h-7 flex-1 min-w-0 flex items-center justify-center text-[11px] ${(rating ?? 0) >= s ? "text-amber-400" : "text-zinc-600 hover:text-amber-500"}`}
              >★</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
