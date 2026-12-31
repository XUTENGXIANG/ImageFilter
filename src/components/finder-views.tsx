// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 访达式浏览组件(feat/finder-grid): 视图切换条/路径栏/列表/分栏/画廊/Quick Look。
// 学的是操作逻辑, 皮肤仍是 IF 的 zinc+emerald。选择集 = 既有勾选集(selectedPaths),
// 焦点 = selectedPhoto; 单击访达语义在 App 层算好集合后提交, 这里只报事件。
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { convertFileSrc } from "@tauri-apps/api/core";
import { FolderClose, Right, Star } from "@icon-park/react";
import type { FolderNode, ScannedPhoto } from "../types";
import type { FinderGroupBy, FinderViewMode } from "../finder";
import { pathSegments } from "../finder";
import { formatBytes } from "../lib/format";
import { Select } from "./ui/select";

export interface FinderHandlers {
  onActivate: (photo: ScannedPhoto, mods: { ctrlKey: boolean; shiftKey: boolean }) => void;
  onOpen: (photo: ScannedPhoto) => void;
  onFocus: (photo: ScannedPhoto) => void;
  onCtx: (photo: ScannedPhoto) => void;
  onDropFiles: (paths: string[], destDir: string) => void;
  onRenameCommit: (photo: ScannedPhoto, newName: string) => void;
  onRenameCancel: () => void;
}

const VIEW_MODES: FinderViewMode[] = ["grid", "list", "columns", "gallery"];

export function FinderBar({ viewMode, onViewMode, groupBy, onGroupBy, activeFolder, onJumpFolder }: {
  viewMode: FinderViewMode;
  onViewMode: (m: FinderViewMode) => void;
  groupBy: FinderGroupBy;
  onGroupBy: (g: FinderGroupBy) => void;
  activeFolder: string;
  onJumpFolder: (path: string) => void;
}) {
  const { t } = useTranslation();
  const segs = activeFolder ? pathSegments(activeFolder) : [];
  return (
    <div className="mb-2 flex items-center gap-2 text-[11px]">
      <div className="flex rounded-full bg-zinc-900/90 border border-white/8 p-0.5" role="tablist" aria-label="view">
        {VIEW_MODES.map((m) => (
          <button key={m} role="tab" aria-selected={viewMode === m}
            onClick={() => onViewMode(m)}
            className={`px-2.5 py-1 rounded-full transition-colors ${viewMode === m ? "bg-emerald-500/15 text-emerald-300" : "text-zinc-500 hover:text-zinc-300"}`}>
            {t(`finder.view${m[0].toUpperCase()}${m.slice(1)}`)}
          </button>
        ))}
      </div>
      <Select value={groupBy} onValueChange={(v) => onGroupBy(v)} ariaLabel={t("finder.groupBy")}
        options={[
          { value: "none" as const, label: t("finder.groupNone") },
          { value: "date" as const, label: t("finder.groupDate") },
          { value: "type" as const, label: t("finder.groupType") },
        ]}
        className="bg-zinc-900/90 text-[11px] leading-none text-zinc-400 border-white/8 px-1.5" />
      {/* 路径栏: 面包屑点击跳级 */}
      <nav aria-label={t("finder.pathBar")} className="ml-1 flex min-w-0 items-center gap-0.5 overflow-hidden text-zinc-500">
        {segs.map((seg, i) => (
          <span key={seg.path} className="flex shrink-0 items-center gap-0.5">
            {i > 0 && <Right theme="outline" size={12} strokeWidth={4} className="text-zinc-700" />}
            <button onClick={() => onJumpFolder(seg.path)}
              className={`max-w-[140px] truncate rounded px-1 py-0.5 hover:bg-zinc-800 hover:text-zinc-200 ${i === segs.length - 1 ? "text-zinc-200 font-medium" : ""}`}>
              {seg.label}
            </button>
          </span>
        ))}
      </nav>
    </div>
  );
}

function dragStart(e: React.DragEvent, photo: ScannedPhoto, selectedPaths: Set<string>) {
  const paths = selectedPaths.has(photo.path) && selectedPaths.size > 1
    ? [...selectedPaths] : [photo.path];
  e.dataTransfer.setData("application/x-if-photos", JSON.stringify(paths));
  e.dataTransfer.effectAllowed = "move";
}

export function dropPaths(e: React.DragEvent): string[] {
  try {
    const raw = e.dataTransfer.getData("application/x-if-photos");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch { return []; }
}

function RenameInput({ photo, onCommit, onCancel }: {
  photo: ScannedPhoto;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(photo.fileName);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = photo.fileName.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : photo.fileName.length);
  }, [photo.fileName]);
  return (
    <input ref={ref} value={value} onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onCommit(value.trim());
        else if (e.key === "Escape") onCancel();
      }}
      onBlur={() => onCommit(value.trim())}
      className="w-full min-w-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[12px] text-zinc-100 outline-none ring-1 ring-emerald-500/60" />
  );
}

export function FinderListView({ groups, thumbnails, selectedPaths, focusPath, ratings, renamingPath, sortBy, sortDir, onSort, handlers }: {
  groups: { key: string; label: string; items: ScannedPhoto[] }[];
  thumbnails: Record<string, string>;
  selectedPaths: Set<string>;
  focusPath: string | null;
  ratings: Record<string, number>;
  renamingPath: string | null;
  sortBy: string;
  sortDir: "asc" | "desc";
  onSort: (key: "name" | "size" | "type" | "date" | "rating") => void;
  handlers: FinderHandlers;
}) {
  const { t } = useTranslation();
  const cols: { key: "name" | "size" | "type" | "date" | "rating"; label: string; cls: string }[] = [
    { key: "name", label: t("finder.colName"), cls: "flex-1 min-w-0 text-left" },
    { key: "size", label: t("finder.colSize"), cls: "w-20 text-right" },
    { key: "type", label: t("finder.colType"), cls: "w-16 text-left" },
    { key: "date", label: t("finder.colDate"), cls: "w-36 text-left" },
    { key: "rating", label: t("finder.colRating"), cls: "w-20 text-left" },
  ];
  return (
    <div className="rounded-2xl border border-white/8 bg-zinc-950/60 overflow-hidden">
      <div className="flex items-center gap-2 px-3 py-1.5 text-[10px] font-semibold tracking-[0.08em] text-zinc-500 border-b border-white/8">
        <span className="w-10 shrink-0" />
        {cols.map((c) => (
          <button key={c.key} onClick={() => onSort(c.key)} className={`${c.cls} hover:text-zinc-300`}>
            {c.label}{sortBy === c.key ? (sortDir === "asc" ? " ↑" : " ↓") : ""}
          </button>
        ))}
      </div>
      {groups.map((g) => (
        <div key={g.key}>
          {groups.length > 1 && (
            <div className="px-3 pt-2.5 pb-1 text-[10px] font-semibold tracking-[0.08em] text-zinc-500">{g.label}</div>
          )}
          {g.items.map((photo) => {
            const checked = selectedPaths.has(photo.path);
            const focused = focusPath === photo.path;
            const thumb = thumbnails[photo.path];
            return (
              <div key={photo.path} data-photo-path={photo.path} role="button" tabIndex={focused ? 0 : -1}
                draggable
                onDragStart={(e) => dragStart(e, photo, selectedPaths)}
                onClick={(e) => handlers.onActivate(photo, { ctrlKey: e.ctrlKey || e.metaKey, shiftKey: e.shiftKey })}
                onDoubleClick={() => handlers.onOpen(photo)}
                onContextMenu={() => handlers.onCtx(photo)}
                onFocus={() => handlers.onFocus(photo)}
                className={`flex items-center gap-2 px-3 py-1 cursor-pointer text-[12px] ${checked ? "bg-emerald-500/12 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50"} ${focused ? "outline outline-1 -outline-offset-1 outline-emerald-500/50" : ""}`}>
                <span className="w-10 h-8 shrink-0 overflow-hidden rounded bg-zinc-900 flex items-center justify-center">
                  {thumb && thumb !== "__err__" ? <img src={thumb} alt="" className="w-full h-full object-cover" loading="lazy" /> : null}
                </span>
                <span className="flex-1 min-w-0 truncate">
                  {renamingPath === photo.path
                    ? <RenameInput photo={photo} onCommit={(n) => handlers.onRenameCommit(photo, n)} onCancel={handlers.onRenameCancel} />
                    : photo.fileName}
                </span>
                <span className="w-20 text-right tabular-nums text-zinc-500">{formatBytes(photo.fileSize)}</span>
                <span className="w-16 uppercase text-zinc-500">{photo.fileName.split(".").pop()}</span>
                <span className="w-36 tabular-nums text-zinc-500">{new Date(photo.modifiedAt).toLocaleString()}</span>
                <span className="w-20 flex gap-px text-amber-400">
                  {Array.from({ length: ratings[photo.path] ?? 0 }, (_, i) => (
                    <Star key={i} theme="filled" size={12} strokeWidth={4} />
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** 分栏: 从根到当前文件夹每级一列(同级文件夹), 末列是当前文件夹照片。 */
export function FinderColumnsView({ folderTree, activeFolder, photos, thumbnails, selectedPaths, focusPath, onJumpFolder, handlers }: {
  folderTree: FolderNode | null;
  activeFolder: string;
  photos: ScannedPhoto[];
  thumbnails: Record<string, string>;
  selectedPaths: Set<string>;
  focusPath: string | null;
  onJumpFolder: (path: string) => void;
  handlers: FinderHandlers;
}) {
  const { t } = useTranslation();
  // 找根→当前链
  const chain: FolderNode[] = [];
  const walk = (node: FolderNode, trail: FolderNode[]): boolean => {
    if (node.path === activeFolder) { chain.push(...trail, node); return true; }
    return node.children.some((c) => walk(c, [...trail, node]));
  };
  if (folderTree) walk(folderTree, []);
  const columns: { parent: FolderNode | null; nodes: FolderNode[]; active: string }[] =
    chain.map((node, i) => ({
      parent: i === 0 ? null : chain[i - 1],
      nodes: i === 0 ? [node] : chain[i - 1].children,
      active: node.path,
    }));
  if (columns.length === 0 && folderTree) columns.push({ parent: null, nodes: [folderTree], active: folderTree.path });
  const current = chain[chain.length - 1];
  return (
    <div className="flex gap-2 overflow-x-auto pb-1">
      {columns.map((col, ci) => (
        <div key={ci} className="w-52 shrink-0 rounded-2xl border border-white/8 bg-zinc-950/60 p-1.5 max-h-[70vh] overflow-auto no-scrollbar">
          {col.nodes.map((node) => (
            <button key={node.path} onClick={() => onJumpFolder(node.path)}
              onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-if-photos")) e.preventDefault(); }}
              onDrop={(e) => { e.preventDefault(); const ps = dropPaths(e); if (ps.length) handlers.onDropFiles(ps, node.path); }}
              className={`flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[12px] ${node.path === col.active ? "bg-emerald-500/12 text-emerald-200" : "text-zinc-400 hover:bg-zinc-800/60"}`}>
              <FolderClose theme="outline" size={14} strokeWidth={4} className="shrink-0 text-zinc-500" />
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              {(node.hasSubdirs || node.children.length > 0) && <Right theme="outline" size={12} strokeWidth={4} className="text-zinc-600" />}
            </button>
          ))}
        </div>
      ))}
      {/* 当前文件夹的子文件夹列(可继续深入/拖放) */}
      {current && current.children.length > 0 && (
        <div className="w-52 shrink-0 rounded-2xl border border-white/8 bg-zinc-950/60 p-1.5 max-h-[70vh] overflow-auto no-scrollbar">
          {current.children.map((node) => (
            <button key={node.path} onClick={() => onJumpFolder(node.path)}
              onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-if-photos")) e.preventDefault(); }}
              onDrop={(e) => { e.preventDefault(); const ps = dropPaths(e); if (ps.length) handlers.onDropFiles(ps, node.path); }}
              className="flex w-full items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[12px] text-zinc-400 hover:bg-zinc-800/60">
              <FolderClose theme="outline" size={14} strokeWidth={4} className="shrink-0 text-zinc-500" />
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              <Right theme="outline" size={12} strokeWidth={4} className="text-zinc-600" />
            </button>
          ))}
        </div>
      )}
      {/* 照片列 */}
      <div className="w-64 shrink-0 rounded-2xl border border-white/8 bg-zinc-950/60 p-1.5 max-h-[70vh] overflow-auto no-scrollbar">
        <div className="px-2 py-1 text-[10px] text-zinc-600">{t("finder.items", { n: photos.length })}</div>
        {photos.map((photo) => {
          const thumb = thumbnails[photo.path];
          return (
            <div key={photo.path} data-photo-path={photo.path} role="button" tabIndex={focusPath === photo.path ? 0 : -1}
              draggable onDragStart={(e) => dragStart(e, photo, selectedPaths)}
              onClick={(e) => handlers.onActivate(photo, { ctrlKey: e.ctrlKey || e.metaKey, shiftKey: e.shiftKey })}
              onDoubleClick={() => handlers.onOpen(photo)}
              onContextMenu={() => handlers.onCtx(photo)}
              onFocus={() => handlers.onFocus(photo)}
              className={`flex items-center gap-2 rounded-xl px-2 py-1 cursor-pointer text-[12px] ${selectedPaths.has(photo.path) ? "bg-emerald-500/12 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800/50"}`}>
              <span className="w-9 h-7 shrink-0 overflow-hidden rounded bg-zinc-900">
                {thumb && thumb !== "__err__" ? <img src={thumb} alt="" className="w-full h-full object-cover" loading="lazy" /> : null}
              </span>
              <span className="min-w-0 flex-1 truncate">{photo.fileName}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function FinderGalleryView({ photos, selectedPhoto, thumbnails, selectedPaths, handlers }: {
  photos: ScannedPhoto[];
  selectedPhoto: ScannedPhoto | null;
  thumbnails: Record<string, string>;
  selectedPaths: Set<string>;
  handlers: FinderHandlers;
}) {
  const { t } = useTranslation();
  const current = selectedPhoto && photos.some((p) => p.path === selectedPhoto.path) ? selectedPhoto : photos[0];
  if (!current) return null;
  const thumb = thumbnails[current.path];
  const src = thumb && thumb !== "__err__" ? thumb : convertFileSrc(current.path);
  return (
    <div className="flex flex-col gap-2">
      <div className="relative flex h-[62vh] items-center justify-center overflow-hidden rounded-2xl border border-white/8 bg-zinc-950/70"
        onDoubleClick={() => handlers.onOpen(current)}>
        <img key={current.path} src={src} alt={current.fileName} className="max-h-full max-w-full object-contain" />
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/55 px-3 py-1 text-[11px] text-zinc-200 backdrop-blur-sm">
          {current.fileName} · {formatBytes(current.fileSize)}
        </div>
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
        {photos.map((photo) => {
          const th = thumbnails[photo.path];
          const active = photo.path === current.path;
          return (
            <button key={photo.path} data-photo-path={photo.path}
              onClick={(e) => { handlers.onFocus(photo); handlers.onActivate(photo, { ctrlKey: e.ctrlKey || e.metaKey, shiftKey: e.shiftKey }); }}
              onDoubleClick={() => handlers.onOpen(photo)}
              onContextMenu={() => handlers.onCtx(photo)}
              className={`h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-zinc-900 ${active ? "ring-2 ring-emerald-500" : selectedPaths.has(photo.path) ? "ring-1 ring-emerald-500/50" : "opacity-70 hover:opacity-100"}`}>
              {th && th !== "__err__" ? <img src={th} alt={photo.fileName} className="h-full w-full object-cover" loading="lazy" /> : null}
            </button>
          );
        })}
      </div>
      <p className="text-center text-[10px] text-zinc-600">{t("finder.galleryHint")}</p>
    </div>
  );
}

/** Quick Look: 空格浮层大预览。查看器是深度验焦(缩放/峰值/评分), 这里只快速看一眼。 */
export function QuickLook({ photo, thumbnail, index, total, onClose }: {
  photo: ScannedPhoto;
  thumbnail?: string;
  index: number;
  total: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = "translate(-50%,-50%) scale(0.92)";
    el.style.opacity = "0";
    const raf = requestAnimationFrame(() => {
      el.style.transition = "transform 260ms cubic-bezier(0.22,1.2,0.36,1), opacity 180ms ease-out";
      el.style.transform = "translate(-50%,-50%) scale(1)";
      el.style.opacity = "1";
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  const src = thumbnail && thumbnail !== "__err__" ? thumbnail : convertFileSrc(photo.path);
  return (
    <div className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm" onClick={onClose} role="dialog" aria-label={t("finder.quickLook")}>
      <div ref={ref} onClick={(e) => e.stopPropagation()}
        className="absolute left-1/2 top-1/2 flex max-h-[86vh] w-[min(880px,92vw)] flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl">
        <img key={photo.path} src={src} alt={photo.fileName} className="min-h-0 flex-1 object-contain bg-black/40" />
        <div className="flex items-center gap-3 px-4 py-2.5 text-[12px] text-zinc-300">
          <span className="min-w-0 flex-1 truncate font-medium">{photo.fileName}</span>
          <span className="tabular-nums text-zinc-500">{formatBytes(photo.fileSize)}</span>
          <span className="tabular-nums text-zinc-500">{index + 1} / {total}</span>
        </div>
      </div>
    </div>
  );
}
