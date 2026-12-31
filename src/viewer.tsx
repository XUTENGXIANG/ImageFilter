// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
// ═══════════════════════════════════════════════════════
// 🎨 图标约定: 本项目所有图标一律使用 bytedance/IconPark (@icon-park/react)
//    参考: https://github.com/bytedance/IconPark
// ═══════════════════════════════════════════════════════
import { Close, Left, Right, RotateOne, Rotate } from "@icon-park/react";
import type { ScannedPhoto } from "./types";
import type { Patch } from "./undo";
import { LABEL_BG, LABEL_ORDER, isLabelChord, type Label } from "./labels";
import {
  anchoredOffset, clampOffset, clampScale, fitScale, panBounds, pixelScale, reanchoredOffset, zoomPercent,
} from "./viewer-zoom";
import { Tip } from "./components/tip";
import {
  animateInertia, animateSpring, rubberBandClamp, VelocityTracker,
  MOTION_TUNING, type InertiaHandle, type SpringHandle, type SpringPreset,
} from "./motion/spring";
import {
  clamp01, containRect, interpRect, lerp, morphChrome, navigationDirection,
  sourceRect, wheelZoomFactor, type Rect,
} from "./motion/geometry";
import { popElement } from "./motion/dom";
import { computeOverlayMasks, overlaySize } from "./viewer-overlay";
import { useLocalStorageBoolean } from "./hooks/use-local-storage-setting";
import { prefersReducedMotion } from "./motion/spring";

export interface ViewerOriginRect { x: number; y: number; w: number; h: number; aspect?: number }

interface Props {
  photos: ScannedPhoto[];
  index: number;
  ratings: Record<string, number>;
  onRate: (path: string, stars: number) => void;
  // ── Phase 4 · 颜色标签 ──
  labels: Record<string, Label>;
  onLabel: (path: string, label: Label | null) => void;
  /** 打标签用的修饰键(Ctrl / Alt, 在设置里选; 见 labels.ts 的 isLabelChord) */
  labelModifier: "ctrl" | "alt";
  onClose: () => void;
  originRect?: ViewerOriginRect; // 缩略图位置(+照片宽高比, 共享元素 morph 用)
  /** 网格缩略图 fit/fill: 决定 morph 起点是留边矩形还是整格裁切 */
  gridFit: "fit" | "fill";
  thumbnails: Record<string, string>; // 已有缩略图缓存 (秒显)
  selectedPaths: Set<string>; // 多选状态(与缩略图联动)
  onToggleSelect: (path: string) => void; // 切换勾选
  autoAdvance: boolean; // 评分后自动跳到下一张(设置项, 默认开)
  // ── Phase 2 撤销/重做 ──
  // 可空: 查看器是纯展示组件, 没接撤销能力时 Ctrl+Z 直接不管(不 preventDefault)
  onUndo?: () => Patch | null;
  onRedo?: () => Patch | null;
  /** 最近一次撤销所作用的那张照片: 撤销前先把画面调回它, 用户才看得见撤了什么 */
  undoTargetPath?: string | null;
  onUndoToast?: (patch: Patch, kind: "undo" | "redo") => void;
}

function preloadImage(src: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    const ready = () => {
      if (typeof img.decode === "function") {
        img.decode().then(() => resolve(src)).catch(() => reject(new Error("decode failed")));
      } else {
        resolve(src);
      }
    };
    img.onload = ready;
    img.onerror = () => reject(new Error("load failed"));
    img.src = src;
  });
}

// 长按(键盘 auto-repeat)必须忽略的一次性按键。评分键在"自动前进"开启后尤其危险:
// 长按 3 一秒会把后面几十张全部打上 3 星 —— 用户看不见的批量误写。
// 不含 ←/→: 方向键长按连翻是既有手感, 不能改。
const NON_REPEAT_KEYS = new Set(["j", "x", "1", "2", "3", "4", "5", "z", "f", "h"]);

/** 适应窗口比例 = 元素布局盒 / 自然尺寸。
 *  用 offsetWidth/offsetHeight(布局盒)而不是 getBoundingClientRect(): 后者含 transform,
 *  旋转 90/270 时宽高互换会算错; 布局盒天然不含 transform, 旋转下同样成立。
 *  返回 0 表示图还没就绪(naturalWidth 为 0)。 */
function fitScaleOf(el: HTMLImageElement): number {
  return fitScale(
    { w: el.offsetWidth, h: el.offsetHeight },
    { w: el.naturalWidth, h: el.naturalHeight },
  );
}

export function PhotoViewer({ photos, index, ratings, onRate, labels, onLabel, labelModifier, onClose, originRect, gridFit, thumbnails, selectedPaths, onToggleSelect, autoAdvance, onUndo, onRedo, undoTargetPath, onUndoToast }: Props) {
  const { t } = useTranslation();
  const [cur, setCur] = useState(index);
  // ── 物理动效状态分工 ──────────────────────────────────────────
  // 逻辑目标(targetRef + scale state): 百分比语义、1:1 判定、
  // 锚点公式都按它算, 动画终点与旧定时过渡时代逐值一致。
  // 呈现值在 presentRef 里, 弹簧逐帧直写 DOM transform, 不触发重渲染。
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(false);
  const [cloneVisible, setCloneVisible] = useState(false);
  const [cloneSrc, setCloneSrc] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const lastSwitchRef = useRef(0);
  const [src, setSrc] = useState<string | null>(null);   // 高清图 (preview/full)
  // 当前上屏的是哪一档: RAW 先内嵌预览秒开、后全解码替换, 工具栏
  // 诚实标注(用户验焦时要知道自己看的是不是全解码像素)。
  const [srcKind, setSrcKind] = useState<"embedded" | "full" | "original" | null>(null);
  // 焦点峰值(F)/高光阴影警告(H): 持久化, 下次打开查看器保持
  const [peaking, setPeaking] = useLocalStorageBoolean("imagefilter-peaking", false);
  const [clipping, setClipping] = useLocalStorageBoolean("imagefilter-clipping", false);
  const [showSrc, setShowSrc] = useState(false);          // 高清图淡入
  const [fallbackThumbs, setFallbackThumbs] = useState<Record<string, string>>({});
  const [scale, setScale] = useState(1);
  // 连续累计角度(可为负/超过 360), 不要取模成 0/90/180/270: 弹簧按数值走,
  // 取模会让 270 → 0 绕一大圈而不是逆时针 90°(旧 CSS 过渡同理)。
  const [pixelView, setPixelView] = useState(false);       // 1:1 实际像素模式标记
  const [fit, setFit] = useState(0);                       // 适应窗口比例(显示当前缩放 % 用; 0=图未就绪)
  const [displayScale, setDisplayScale] = useState(1);     // 呈现缩放(百分比显示跟手走, 按整数 % 节流同步)
  const imgRef = useRef<HTMLImageElement | null>(null);    // 高清图(读 naturalWidth / 布局盒)
  const areaRef = useRef<HTMLDivElement | null>(null);     // 图片区容器(算鼠标相对中心坐标)
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const footerRef = useRef<HTMLDivElement | null>(null);
  const slideWrapRef = useRef<HTMLDivElement | null>(null); // 外层: 切图位移 + morph 淡入缩放
  const stageRef = useRef<HTMLDivElement | null>(null);     // 内层: 缩放/平移/旋转(缩略图+高清图一起动)
  const cloneRef = useRef<HTMLDivElement | null>(null);     // 共享元素克隆图
  const hoverRef = useRef({ x: 0, y: 0 });                 // 鼠标相对容器中心; 没进过图区就是 {0,0}
  const anchorRef = useRef({ x: 0, y: 0 });                // 上次 1:1 计算用的锚点(src 换图后重锚用)
  const natRef = useRef({ w: 0, h: 0 });                   // 上次 1:1 计算时的自然尺寸(同上)
  const lastResetPathRef = useRef<string | null>(null);    // 只有真换图才重置缩放/旋转/偏移
  const dragRef = useRef<{ startX: number; startY: number; ox: number; oy: number; dragging: boolean }>({ startX: 0, startY: 0, ox: 0, oy: 0, dragging: false });
  const trackerRef = useRef(new VelocityTracker());
  const loadedSrcRef = useRef<Record<string, { src: string; kind: "embedded" | "full" | "original" }>>({});
  const currentPathRef = useRef<string | null>(null);
  // 用户"正在看的那张"的路径 — 只由打开/切换写入(加载流程不写),
  // 列表被星级筛选收缩时据此重锚, 避免悄悄换成另一张
  const anchorPathRef = useRef<string | null>(photos[index]?.path ?? null);
  const prefetchingRef = useRef<Set<string>>(new Set());
  const prefetchTimerRef = useRef<number | undefined>(undefined);
  const curRef = useRef(cur);
  curRef.current = cur;
  const leavingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const fitRef = useRef(0);
  const lastPercentRef = useRef<number | null>(null);
  const popTimersRef = useRef<number[]>([]);
  const starRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const labelRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const checkRef = useRef<HTMLButtonElement | null>(null);
  const peakingBtnRef = useRef<HTMLButtonElement | null>(null);
  const clippingBtnRef = useRef<HTMLButtonElement | null>(null);
  const overlayBaseRef = useRef<HTMLCanvasElement | null>(null);  // 峰值+欠曝静态层
  const overlayBlinkRef = useRef<HTMLCanvasElement | null>(null); // 过曝闪烁层
  const overlayGenRef = useRef(0); // 切图/开关竞态令牌: 旧计算结果作废

  // 呈现值与逻辑目标
  const presentRef = useRef({ scale: 1, x: 0, y: 0, rot: 0, slideX: 0, slideScale: 1 });
  const targetRef = useRef({ scale: 1, x: 0, y: 0, rot: 0 });
  const zoomHandleRef = useRef<SpringHandle | null>(null);
  const rotHandleRef = useRef<SpringHandle | null>(null);
  const slideHandleRef = useRef<SpringHandle | null>(null);
  const inertiaHandleRef = useRef<InertiaHandle | null>(null);
  const morphHandleRef = useRef<SpringHandle | null>(null);
  const morphRef = useRef<{
    p: number; target: 0 | 1; clone: boolean; from: Rect | null; to: Rect | null;
  }>({ p: 0, target: 1, clone: false, from: null, to: null });

  const photo = photos[cur];

  // ── DOM 直写 ──────────────────────────────────────────────────
  const writeStage = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const p = presentRef.current;
    el.style.transform = `translate(${p.x}px, ${p.y}px) rotate(${p.rot}deg) scale(${p.scale})`;
  }, []);

  const writeSlide = useCallback(() => {
    const el = slideWrapRef.current;
    if (!el) return;
    const p = presentRef.current;
    // 无克隆图时 morph 靠微缩放+淡入: 额外乘一个 morph 缩放
    const morphScale = morphRef.current.clone ? 1 : lerp(0.97, 1, clamp01(morphRef.current.p));
    el.style.transform = `translateX(${p.slideX}px) scale(${p.slideScale * morphScale})`;
  }, []);

  const writeMorph = useCallback((p: number) => {
    morphRef.current.p = p;
    const chrome = morphChrome(clamp01(p));
    if (backdropRef.current) backdropRef.current.style.opacity = String(chrome.backdrop);
    if (slideWrapRef.current) {
      slideWrapRef.current.style.opacity = String(morphRef.current.clone ? chrome.stage : clamp01(p));
    }
    for (const [el, dir] of [[toolbarRef.current, -1], [footerRef.current, 1]] as const) {
      if (!el) continue;
      el.style.opacity = String(chrome.chrome);
      el.style.transform = `translateY(${dir * 8 * (1 - chrome.chrome)}px)`;
    }
    const clone = cloneRef.current;
    const { from, to } = morphRef.current;
    if (clone && from && to) {
      const r = interpRect(from, to, p);
      // 宽高逐帧写: 只有这一张克隆图, 布局成本可忽略; 换来的是
      // object-cover 裁切渐变(fill 网格展开被裁部分)且像素不被非等比拉伸。
      clone.style.transform = `translate(${r.x}px, ${r.y}px)`;
      clone.style.width = `${r.w}px`;
      clone.style.height = `${r.h}px`;
      clone.style.borderRadius = `${lerp(8, 0, clamp01(p))}px`;
    }
    writeSlide();
  }, [writeSlide]);

  const syncLogical = useCallback((s: number, x: number, y: number) => {
    targetRef.current.scale = s;
    targetRef.current.x = x;
    targetRef.current.y = y;
    setScale(s);
  }, []);

  const noteDisplayScale = useCallback((s: number) => {
    const pct = zoomPercent(s, fitRef.current);
    if (pct !== lastPercentRef.current) {
      lastPercentRef.current = pct;
      setDisplayScale(s);
    }
  }, []);

  // ── 缩放/平移弹簧(log 空间缩放: 等比感恒定, 过冲是比例过冲不是像素过冲) ──
  const startZoomPan = useCallback((config: SpringPreset, toScale: number, toX: number, toY: number) => {
    inertiaHandleRef.current?.stop();
    inertiaHandleRef.current = null;
    const prev = zoomHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0, 0, 0];
    prev?.stop();
    const p = presentRef.current;
    zoomHandleRef.current = animateSpring({
      from: [Math.log(p.scale), p.x, p.y],
      to: [Math.log(toScale), toX, toY],
      config,
      velocity,
      restEps: 0.0005,
      onUpdate: ([logS, x, y]) => {
        p.scale = Math.exp(logS);
        p.x = x;
        p.y = y;
        writeStage();
        noteDisplayScale(p.scale);
      },
      onRest: () => {
        p.scale = toScale;
        p.x = toX;
        p.y = toY;
        writeStage();
        setDisplayScale(toScale);
        lastPercentRef.current = zoomPercent(toScale, fitRef.current);
      },
    });
  }, [writeStage, noteDisplayScale]);

  const startRotation = useCallback((toRot: number, config: SpringPreset = "snappy") => {
    const prev = rotHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    const p = presentRef.current;
    rotHandleRef.current = animateSpring({
      from: [p.rot],
      to: [toRot],
      config,
      velocity,
      restEps: 0.01,
      onUpdate: ([r]) => {
        p.rot = r;
        writeStage();
      },
    });
  }, [writeStage]);

  const rotateBy = useCallback((delta: number) => {
    const to = targetRef.current.rot + delta;
    targetRef.current.rot = to;
    startRotation(to);
  }, [startRotation]);

  // 切图滑入: 新图从方向侧滑入+微缩放落定。只动外层, 与内层缩放旋转互不打架;
  // 连按时从当前呈现值重开并继承速度, 不排队、不阻塞 navigateTo/评分。
  const startSlide = useCallback((dir: -1 | 1) => {
    const prev = slideHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0, 0];
    prev?.stop();
    const p = presentRef.current;
    p.slideX = dir * MOTION_TUNING.photoSlidePx;
    p.slideScale = MOTION_TUNING.photoSlideScale;
    writeSlide();
    slideHandleRef.current = animateSpring({
      from: [p.slideX, Math.log(p.slideScale)],
      to: [0, 0],
      config: "snappy",
      velocity,
      restEps: 0.0005,
      onUpdate: ([x, logS]) => {
        p.slideX = x;
        p.slideScale = Math.exp(logS);
        writeSlide();
      },
    });
  }, [writeSlide]);

  const commitLoaded = useCallback(
    (path: string, ready: string, kind: "embedded" | "full" | "original") => {
      // 全解码不被后到的内嵌预览覆盖(预加载竞态)
      const prev = loadedSrcRef.current[path];
      if (!(prev?.kind === "full" && kind === "embedded")) {
        loadedSrcRef.current[path] = { src: ready, kind };
      }
      if (currentPathRef.current === path) {
        if (kind === "embedded" && prev?.kind === "full") return;
        setSrc(ready);
        setSrcKind(kind);
        setShowSrc(true);
      }
    },
    [],
  );

  const prefetchNeighbors = useCallback((list: ScannedPhoto[], idx: number) => {
    const pending: string[] = [];
    for (const ni of [idx - 1, idx + 1]) {
      const neighbor = list[ni];
      if (!neighbor || loadedSrcRef.current[neighbor.path] || prefetchingRef.current.has(neighbor.path)) continue;
      prefetchingRef.current.add(neighbor.path);
      pending.push(neighbor.path);
    }
    for (const path of pending) {
      invoke<string>("get_preview_image", { filePath: path })
        .then((p) => preloadImage(convertFileSrc(p)))
        .then((ready) => {
          if (loadedSrcRef.current[path]?.kind !== "full") {
            loadedSrcRef.current[path] = { src: ready, kind: "embedded" };
          }
        })
        .catch(() => {})
        .finally(() => { prefetchingRef.current.delete(path); });
    }
  }, []);

  const schedulePrefetch = useCallback((list: ScannedPhoto[], idx: number) => {
    if (prefetchTimerRef.current) window.clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = undefined;
      prefetchNeighbors(list, idx);
    }, 250);
  }, [prefetchNeighbors]);

  const navigateTo = useCallback((next: number, explicitDir?: number) => {
    const target = photos[next];
    if (!target) return;
    const dir = navigationDirection(curRef.current, next, explicitDir);
    // 开场 morph 还没落定就切图: 克隆图还是上一张的, 直接完成 morph
    // 让舞台接管, 免得旧图克隆盖在新图上面
    if (morphRef.current.target === 1 && morphRef.current.p < 1) {
      morphHandleRef.current?.finish();
    }
    currentPathRef.current = target.path;
    anchorPathRef.current = target.path;
    const cached = loadedSrcRef.current[target.path];
    if (cached) {
      setSrc(cached.src);
      setSrcKind(cached.kind);
      setShowSrc(true);
    } else {
      // 不主动清空当前图: 新图就绪前保留旧图, 避免空 src 黑帧
    }
    setCur(next);
    if (dir !== 0) startSlide(dir);
  }, [photos, startSlide]);

  // ── 共享元素 morph: 克隆缩略图从卡片 rect 生长到 contain rect ──
  // 旧实现是 clip-path 全屏重绘; 克隆图只动一张图的盒子, 便宜得多,
  // 且照片本身在移动(空间连续), 不是一块黑幕在扩张。
  const thumbSrcOf = useCallback((path: string): string | null => {
    const t = thumbnails[path];
    if (t && t !== "__err__") return t;
    return fallbackThumbs[path] ?? null;
  }, [thumbnails, fallbackThumbs]);

  const aspectOf = useCallback((p: ScannedPhoto): number | null => {
    const { imageWidth: w, imageHeight: h } = p.exif;
    if (w && h) return w / h;
    const el = imgRef.current;
    if (el && el.naturalWidth && lastResetPathRef.current === p.path) {
      return el.naturalWidth / el.naturalHeight;
    }
    return null;
  }, []);

  const startMorphSpring = useCallback((to: 0 | 1) => {
    morphRef.current.target = to;
    const handle = morphHandleRef.current;
    if (handle) {
      // 可打断: 改目标即可, 当前呈现值与速度原样继承
      handle.retarget([to]);
      return;
    }
    morphHandleRef.current = animateSpring({
      from: [morphRef.current.p],
      to: [to],
      config: "gentle",
      restEps: 0.0005,
      onUpdate: ([p]) => writeMorph(p),
      onRest: () => {
        if (morphRef.current.target === 1) {
          setEntered(true);
          setCloneVisible(false);
          writeMorph(1);
        } else {
          onCloseRef.current();
        }
      },
    });
  }, [writeMorph]);

  // 进入: 首帧前量好 rect 并把克隆图摆到卡片位置, 再弹簧生长。
  // 无 originRect/无缩略图/量不到宽高比时退化为淡入+微缩放。
  useLayoutEffect(() => {
    const area = areaRef.current;
    const first = photos[index];
    let cloned = false;
    if (area && first && originRect) {
      const aspect = originRect.aspect ?? aspectOf(first);
      const thumb = thumbSrcOf(first.path);
      if (aspect && thumb) {
        const a = area.getBoundingClientRect();
        morphRef.current.from = sourceRect(originRect, aspect, gridFit);
        morphRef.current.to = containRect(
          { x: a.x, y: a.y, w: a.width, h: a.height },
          aspect,
          first.exif.imageWidth ?? Infinity,
          first.exif.imageHeight ?? Infinity,
        );
        morphRef.current.clone = true;
        setCloneSrc(thumb);
        setCloneVisible(true);
        cloned = true;
      }
    }
    if (!cloned) morphRef.current.clone = false;
    writeMorph(0);
    writeStage();
    startMorphSpring(1);
    // 只在挂载时跑一次: originRect/photos 是打开那一刻的快照
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 关闭: 按当前照片现测网格卡片 rect 缩回去(切过图也缩回对的那张);
  // 查不到/卡片在屏外/正在缩放旋转时退化为淡出+微缩放。
  // 关闭中途可打断: Esc 或点图片区反向长回来(见键盘/鼠标处理)。
  const handleClose = useCallback(() => {
    if (leavingRef.current) {
      // 已在关闭中又点关闭按钮 = 确认关闭, 直接到位
      morphHandleRef.current?.finish();
      return;
    }
    const p = presentRef.current;
    const area = areaRef.current;
    let cloned = false;
    if (photo && area && Math.abs(p.scale - 1) < 0.01 && ((p.rot % 360) + 360) % 360 === 0) {
      const aspect = aspectOf(photo);
      const thumb = thumbSrcOf(photo.path) ?? src;
      const card = Array.from(document.querySelectorAll<HTMLElement>("[data-photo-path]"))
        .find((el) => el.dataset.photoPath === photo.path);
      const r = card?.getBoundingClientRect();
      const onScreen = r && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
      if (aspect && thumb && r && onScreen) {
        const a = area.getBoundingClientRect();
        morphRef.current.from = sourceRect({ x: r.x, y: r.y, w: r.width, h: r.height }, aspect, gridFit);
        morphRef.current.to = containRect(
          { x: a.x, y: a.y, w: a.width, h: a.height },
          aspect,
          photo.exif.imageWidth ?? Infinity,
          photo.exif.imageHeight ?? Infinity,
        );
        morphRef.current.clone = true;
        setCloneSrc(thumb);
        setCloneVisible(true);
        cloned = true;
      }
    }
    if (!cloned) morphRef.current.clone = false;
    leavingRef.current = true;
    setLeaving(true);
    setEntered(false);
    if (cloned) {
      // 等克隆图挂载一帧再反向, 免得它从旧位置闪现
      writeMorph(morphRef.current.p);
      requestAnimationFrame(() => {
        if (leavingRef.current) startMorphSpring(0);
      });
    } else {
      startMorphSpring(0);
    }
  }, [photo, aspectOf, thumbSrcOf, src, gridFit, writeMorph, startMorphSpring]);

  const reverseClose = useCallback(() => {
    if (!leavingRef.current) return;
    leavingRef.current = false;
    setLeaving(false);
    startMorphSpring(1);
  }, [startMorphSpring]);

  // 评分后自动前进: 最后一张直接关闭查看器回网格(不回卷到第一张, 否则 culling 永不结束)。
  //
  // ⚠️ 两条不许动的约束(重构前先读这里):
  // 1. 不要在这里、也不要在 navigateTo 里写 lastSwitchRef。该 ref 由下面"渐进加载"effect 内
  //    唯一写入, 语义是"距上次真正换图多久", 用于 <500ms 时把预览请求 debounce 120ms。
  //    若在评分路径上再写一次, 自动前进会把时间戳刷成"刚刚" → rapid 恒真,
  //    慢速逐张评分也会白等 120ms。
  // 2. 不要 await 图片加载完成再前进: 等加载会把"评分"变成有延迟的动作, 只刷新键位流即可。
  const autoNext = useCallback(() => {
    if (!autoAdvance) return;
    if (cur + 1 < photos.length) navigateTo(cur + 1, 1);
    else handleClose();
  }, [autoAdvance, cur, photos.length, navigateTo, handleClose]);

  // 把 offset 夹回平移边界内(图边最多推到容器边, 拖不丢)。
  // 量不到尺寸时原样返回, 不猜。
  const clampPan = useCallback((next: { x: number; y: number }, atScale: number) => {
    const el = imgRef.current;
    const area = areaRef.current;
    if (!el || !area) return next;
    return clampOffset(
      next,
      { w: el.offsetWidth, h: el.offsetHeight },
      atScale,
      { w: area.clientWidth, h: area.clientHeight },
      targetRef.current.rot,
    );
  }, []);

  // 量当前图的适应比例(工具栏显示缩放 % 用)。图加载完/窗口尺寸变了都要重量。
  const measureFit = useCallback(() => {
    const el = imgRef.current;
    if (el) {
      const f = fitScaleOf(el);
      fitRef.current = f;
      setFit(f);
    }
  }, []);
  useEffect(() => {
    window.addEventListener("resize", measureFit);
    return () => window.removeEventListener("resize", measureFit);
  }, [measureFit]);

  // ── 焦点峰值 / 裁切警告叠加层 ────────────────────────────────
  // 两张 canvas 与 <img> 同在 stage 内: 缩放/平移/旋转的弹簧
  // transform 一起作用, 天然对齐, 不逐帧重算。掩码只在换图或
  // 开关变化时算一次(分析长边封顶 1280, 见 viewer-overlay.ts),
  // 过曝闪烁只切闪烁层 opacity。计算走独立 Image(crossOrigin),
  // 拿不到像素(asset 协议 CORS 异常)就静默不显示, 不影响看图。
  const syncOverlayBox = useCallback(() => {
    const img = imgRef.current;
    if (!img) return;
    for (const canvas of [overlayBaseRef.current, overlayBlinkRef.current]) {
      if (!canvas) continue;
      canvas.style.left = `${img.offsetLeft}px`;
      canvas.style.top = `${img.offsetTop}px`;
      canvas.style.width = `${img.offsetWidth}px`;
      canvas.style.height = `${img.offsetHeight}px`;
    }
  }, []);

  useEffect(() => {
    const gen = ++overlayGenRef.current;
    const base = overlayBaseRef.current;
    const blink = overlayBlinkRef.current;
    if (!peaking && !clipping) {
      for (const c of [base, blink]) {
        c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
        if (c) c.style.opacity = "0";
      }
      return;
    }
    if (!src || !showSrc) return;
    // 延迟计算: 切图滑入动画先落定, 掩码计算不抢动画帧;
    // 快速连翻时旧任务被 gen 令牌作废, 不堆积。
    const timer = window.setTimeout(() => computeOverlay(gen), 160);
    return () => window.clearTimeout(timer);
  }, [peaking, clipping, src, showSrc, syncOverlayBox]);

  const computeOverlay = useCallback((gen: number) => {
    if (!src) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (overlayGenRef.current !== gen) return;
      const { w, h } = overlaySize(img.naturalWidth, img.naturalHeight);
      if (!w || !h) return;
      // 让出当前帧再算: 切图动画优先, 掩码晚一帧无感
      requestAnimationFrame(() => {
        if (overlayGenRef.current !== gen) return;
        try {
          const work = document.createElement("canvas");
          work.width = w;
          work.height = h;
          const wctx = work.getContext("2d", { willReadFrequently: true });
          if (!wctx) return;
          wctx.drawImage(img, 0, 0, w, h);
          const pixels = wctx.getImageData(0, 0, w, h);
          const masks = computeOverlayMasks(pixels.data, w, h, { peaking, clipping });
          if (overlayGenRef.current !== gen) return;
          const paint = (canvas: HTMLCanvasElement | null, data: Uint8ClampedArray) => {
            if (!canvas) return;
            canvas.width = w;
            canvas.height = h;
            canvas.getContext("2d")?.putImageData(new ImageData(data, w, h), 0, 0);
          };
          paint(overlayBaseRef.current, masks.base);
          paint(overlayBlinkRef.current, masks.blink);
          if (overlayBaseRef.current) overlayBaseRef.current.style.opacity = "1";
          if (overlayBlinkRef.current) {
            overlayBlinkRef.current.style.opacity =
              masks.clipHighPixels > 0 ? "1" : "0";
          }
          syncOverlayBox();
        } catch {
          // canvas 被污染/解码失败: 叠加层不可用, 主图不受影响
        }
      });
    };
    img.src = src;
  }, [peaking, clipping, src, syncOverlayBox]);

  // 过曝周期闪烁: 只翻 opacity; reduced-motion 时静态常亮
  useEffect(() => {
    if (!clipping || prefersReducedMotion()) return;
    let on = true;
    const timer = window.setInterval(() => {
      const blink = overlayBlinkRef.current;
      if (!blink || blink.width === 0) return;
      on = !on;
      blink.style.opacity = on ? "1" : "0.12";
    }, 550);
    return () => window.clearInterval(timer);
  }, [clipping, src]);

  useEffect(() => {
    window.addEventListener("resize", syncOverlayBox);
    return () => window.removeEventListener("resize", syncOverlayBox);
  }, [syncOverlayBox]);

  // ── 1:1 实际像素查看 (Z) ──────────────────────────────────
  // 锚点公式: 屏幕坐标 = scale × 布局坐标 + offset
  // (img 在图片区容器内 justify/items-center 居中, 故"容器中心" = "图片布局盒中心",
  //  hoverRef 与布局坐标同一个系)。
  // 要求鼠标下的图面点在缩放前后停在同一个屏幕点 (cx, cy):
  //   之前 cx = scale·px + offset.x  →  px = (cx − offset.x) / scale
  //   之后 cx = k·px + offset.x'      →  offset.x' = cx − k·(cx − offset.x)/scale
  // 文档给的 offset.x + (cx − offset.x)(1 − k) 是本式在 scale === 1 时的特例;
  // 用户可能已滚轮缩放到别的倍数再按 Z, 所以这里用通式(scale===1 时与文档完全一致)。
  // 弹簧化后公式按"逻辑目标"算, 动画终点与旧瞬时版逐值一致, 只是路上走弹簧。
  const applyPixelView = useCallback((anchor: { x: number; y: number }) => {
    const el = imgRef.current;
    if (!el) return false;                            // 高清图还没挂载
    const fitNow = fitScaleOf(el);
    if (!fitNow) return false;                        // naturalWidth 还没就绪
    const k = pixelScale(fitNow);                     // 夹到既有 0.2–8 缩放上下限
    anchorRef.current = anchor;
    natRef.current = { w: el.naturalWidth, h: el.naturalHeight };
    fitRef.current = fitNow;
    setFit(fitNow);
    const target = targetRef.current;
    const off = clampPan(anchoredOffset(anchor, { x: target.x, y: target.y }, target.scale, k), k);
    syncLogical(k, off.x, off.y);
    setPixelView(true);
    startZoomPan("gentle", k, off.x, off.y);
    return true;
  }, [clampPan, syncLogical, startZoomPan]);

  // 用独立标记判定是否处于 1:1, 而不是 scale > 1: 小图(小于窗口)的 1:1 比例 < 1,
  // 用 scale > 1 判定会陷入"再按 Z 又进 1:1"的死循环。
  const togglePixelView = useCallback(() => {
    if (pixelView) {
      syncLogical(1, 0, 0);
      setPixelView(false);
      startZoomPan("gentle", 1, 0, 0);
      return;
    }
    // 旋转 90/270 时图面点与鼠标位置不再满足"平移 + 等比缩放", 退回以视图中心为锚
    applyPixelView(targetRef.current.rot % 360 === 0 ? hoverRef.current : { x: 0, y: 0 });
  }, [pixelView, applyPixelView, syncLogical, startZoomPan]);

  // 内嵌预览图换成全解码图后 naturalWidth 变了(例如 1616 → 6000), 若仍在 1:1 需按新尺寸
  // 重算, 并把锚点上的图面内容钉回原位: offset' = anchor − (naturalNew / naturalOld)·(anchor − offset)
  // (由 k·布局盒 = natural 恒等式推出, 与容器尺寸无关)
  // 这是"钉住内容"的修正, 不是用户动作: 瞬时到位, 不走弹簧(走弹簧反而让内容漂移)。
  const reapplyPixelView = useCallback(() => {
    const el = imgRef.current;
    if (!el || !el.naturalWidth || !natRef.current.w) return;
    const fitNow = fitScaleOf(el);
    if (!fitNow) return;
    const a = anchorRef.current;
    const ratio = {
      x: el.naturalWidth / natRef.current.w,
      y: el.naturalHeight / natRef.current.h,
    };
    const k = pixelScale(fitNow);
    fitRef.current = fitNow;
    setFit(fitNow);
    const target = targetRef.current;
    const off = clampPan(reanchoredOffset(a, { x: target.x, y: target.y }, ratio), k);
    natRef.current = { w: el.naturalWidth, h: el.naturalHeight };
    zoomHandleRef.current?.stop();
    presentRef.current.scale = k;
    presentRef.current.x = off.x;
    presentRef.current.y = off.y;
    syncLogical(k, off.x, off.y);
    setDisplayScale(k);
    writeStage();
  }, [clampPan, syncLogical, writeStage]);

  // 星级/标签/勾选点按弹跳(小庆祝元素, 允许过冲)。逐颗错峰 35ms,
  // 动画不阻塞评分与自动前进 —— 星在工具栏上, 切图后照样看得见。
  const popStars = useCallback((stars: number) => {
    for (let i = 0; i < stars; i++) {
      const el = starRefs.current[i];
      if (!el) continue;
      if (i === 0) popElement(el);
      else popTimersRef.current.push(window.setTimeout(() => popElement(el), i * 35));
    }
  }, []);

  const rateAndAdvance = useCallback((path: string, stars: number) => {
    popStars(Math.max(1, stars));
    onRate(path, stars);
    autoNext();
  }, [popStars, onRate, autoNext]);

  // 渐进加载: 先内嵌JPEG秒开, 后台全解码后无感替换
  useEffect(() => {
    if (!photo) return;
    const path = photo.path;
    currentPathRef.current = path;
    const cached = loadedSrcRef.current[path];
    // 只在"真的换图"时重置缩放/旋转/偏移: 评分会让 sortedPhotos 换新数组引用, 本 effect
    // 随之重跑 —— 不守卫的话"在 1:1 下打分"(自动前进关闭时)会被弹回适应窗口。
    if (lastResetPathRef.current !== path) {
      lastResetPathRef.current = path;
      zoomHandleRef.current?.stop();
      rotHandleRef.current?.stop();
      inertiaHandleRef.current?.stop();
      inertiaHandleRef.current = null;
      presentRef.current.scale = 1;
      presentRef.current.x = 0;
      presentRef.current.y = 0;
      presentRef.current.rot = 0;
      targetRef.current = { scale: 1, x: 0, y: 0, rot: 0 };
      writeStage();
      setScale(1);
      setDisplayScale(1);
      lastPercentRef.current = null;
      setPixelView(false);
    }
    if (cached) {
      setSrc(cached.src);
      setSrcKind(cached.kind);
      setShowSrc(true);
    } else {
      // 不主动清空当前图: 新图就绪前保留旧图, 避免空 src 黑帧
    }

    let cancelled = false;

    const knownThumb = thumbnails[path] && thumbnails[path] !== "__err__"
      ? thumbnails[path]
      : fallbackThumbs[path];
    if (!cached && !knownThumb) {
      invoke<string>("get_thumbnail_path", { filePath: path, maxSize: 300 })
        .then((p) => {
          if (!cancelled) {
            setFallbackThumbs((prev) => ({ ...prev, [path]: convertFileSrc(p) }));
          }
        })
        .catch(() => {});
    }

    const handleReady = (kind: "embedded" | "full" | "original") => (ready: string) => {
      if (cancelled) {
        // 已切走也记缓存(下次回来秒显), 但不抢当前画面
        if (loadedSrcRef.current[path]?.kind !== "full") {
          loadedSrcRef.current[path] = { src: ready, kind };
        }
        return;
      }
      commitLoaded(path, ready, kind);
      schedulePrefetch(photos, cur);
    };

    // 非RAW直接显示原文件（零解码）
    if (!photo.isRaw) {
      const src = convertFileSrc(photo.path);
      if (!cached) {
        preloadImage(src).then(handleReady("original"));
      } else {
        schedulePrefetch(photos, cur);
      }
      return () => {
        cancelled = true;
        if (prefetchTimerRef.current) {
          window.clearTimeout(prefetchTimerRef.current);
          prefetchTimerRef.current = undefined;
        }
      };
    }

    let fullTimer: number | undefined;

    // 第1步: 内嵌JPEG — 单次切换立即发(零延迟), 快速连续切换时debounce 120ms
    // lastSwitchRef 只由本处写入: 任何"切换路径"的代码(navigateTo/autoNext)都不得写它,
    // 否则 rapid 判定被刷新成恒真, 慢速评分也会白等 120ms(见 autoNext 上方注释)。
    const now = performance.now();
    const rapid = now - lastSwitchRef.current < 500;
    lastSwitchRef.current = now;
    const doPreview = () => {
      invoke<string>("get_preview_image", { filePath: photo.path })
        .then((p) => {
          return preloadImage(convertFileSrc(p));
        })
        .then(handleReady("embedded"))
        .catch(() => {});
    };
    if (rapid) {
      const pt = window.setTimeout(doPreview, 120);
      return () => {
        cancelled = true;
        window.clearTimeout(pt);
        window.clearTimeout(fullTimer);
        if (prefetchTimerRef.current) {
          window.clearTimeout(prefetchTimerRef.current);
          prefetchTimerRef.current = undefined;
        }
      };
    }
    doPreview();

    // 第2步: 后台全解码（debounce 600ms — 快速切换时旧请求根本不发）
    fullTimer = window.setTimeout(() => {
      invoke<string>("get_full_image", { filePath: photo.path })
        .then((p) => {
          return preloadImage(convertFileSrc(p));
        })
        .then(handleReady("full"))
        .catch(() => {});
    }, 600);

    return () => {
      cancelled = true;
      window.clearTimeout(fullTimer);
      if (prefetchTimerRef.current) {
        window.clearTimeout(prefetchTimerRef.current);
        prefetchTimerRef.current = undefined;
      }
    };
  }, [photo, photos, cur, commitLoaded, schedulePrefetch, writeStage]);

  // 列表被星级筛选/评分变更收缩后重锚: 始终显示"原来看的那张"。
  // 若它已不在列表中(典型场景: 开着 ≥N 星筛选, 在查看器里给它打了更低的星),
  // 就关闭查看器 —— 而不是让 cur 指向另一张照片、悄悄换了内容。
  useEffect(() => {
    if (photos.length === 0) {
      onClose();
      return;
    }
    const wanted = anchorPathRef.current;
    if (wanted === null) return;
    const idx = photos.findIndex((p) => p.path === wanted);
    if (idx === -1) {
      onClose();
      return;
    }
    if (idx !== cur) setCur(idx);
  }, [photos, cur, onClose]);

  // 导航按钮显隐: 鼠标移动显示, 静止2秒隐藏
  const [showNav, setShowNav] = useState(true);
  const navTimer = useRef<number | undefined>(undefined);
  const showNavOnMove = () => {
    setShowNav(true);
    window.clearTimeout(navTimer.current);
    navTimer.current = window.setTimeout(() => setShowNav(false), 2000);
  };

  // 卸载时停掉所有弹簧, 免得回调写已卸载的 DOM
  useEffect(() => () => {
    zoomHandleRef.current?.stop();
    rotHandleRef.current?.stop();
    slideHandleRef.current?.stop();
    inertiaHandleRef.current?.stop();
    morphHandleRef.current?.stop();
    popTimersRef.current.forEach((id) => window.clearTimeout(id));
  }, []);

  // +/-/0 缩放命令: 目标累加在 targetRef 上, 连按保速可打断
  const zoomCommand = useCallback((factor: number) => {
    setPixelView(false);
    const target = targetRef.current;
    const next = clampScale(target.scale * factor);
    const off = next <= 1 ? { x: 0, y: 0 } : clampPan({ x: target.x, y: target.y }, next);
    syncLogical(next, off.x, off.y);
    startZoomPan("snappy", next, off.x, off.y);
  }, [clampPan, syncLogical, startZoomPan]);

  const resetView = useCallback(() => {
    setPixelView(false);
    syncLogical(1, 0, 0);
    startZoomPan("gentle", 1, 0, 0);
    // 旋转回到最近的整圈(视觉同 0°, 路径最短, 不绕大圈)
    const toRot = Math.round(targetRef.current.rot / 360) * 360;
    targetRef.current.rot = toRot;
    startRotation(toRot, "gentle");
  }, [syncLogical, startZoomPan, startRotation]);

  // Keyboard: ←/→ navigate, Esc close, +/- zoom, J/X/1-5 rate
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // 长按(auto-repeat)不重复触发一次性动作(评分): 自动前进开启时长按 3
      // 会把后续几十张全部打成 3 星。←/→ 不在名单内, 保留长按连翻。
      if (e.repeat && NON_REPEAT_KEYS.has(e.key.toLowerCase())) return;
      // 关闭中途打断: Esc/方向键把查看器长回来(速度连续反向), 这一次按键只做反悔
      if (leavingRef.current && (e.key === "Escape" || e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        reverseClose();
        return;
      }
      // Phase 2: 查看器内的 Ctrl+Z / Ctrl+Shift+Z。
      // App 的 window 监听器在查看器打开时**整体早退**(App.tsx 的 viewerIndex 判断),
      // 所以这里是查看器内撤销的唯一入口, 不会双触发。
      // `z` 在 NON_REPEAT_KEYS 里(防长按 Z 连切 1:1), 故长按 Ctrl+Z 不会连撤 ——
      // 这是有意的: 否则手抖按住就是"一口气退掉几十步"且不可预期, 本 Phase 不做节流。
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
      if (mod && e.key.toLowerCase() === "z") {
        if (!onUndo || !photo) return;             // 未接撤销能力/图未就绪: 不抢浏览器原生撤销
        // 撤销要作用在"被改的那张"上: 自动前进可能已经把画面带到下一张了,
        // 先把画面调回补丁里的那张, 用户才看得见撤了什么(见 docs 会话 ②/§3.3)
        if (undoTargetPath && undoTargetPath !== photo.path) {
          const i = photos.findIndex((p) => p.path === undoTargetPath);
          if (i >= 0) navigateTo(i);
        }
        const done = e.shiftKey ? (onRedo ? onRedo() : null) : onUndo();
        // 不调 autoNext(): 撤销是"我改主意", 一撤销就前进会让被撤的那张立刻滑走。
        // 也不碰 scale/offset/rotation/pixelView —— 撤销不改路径就不该动画面状态。
        if (done) {
          e.preventDefault();
          onUndoToast?.(done, e.shiftKey ? "redo" : "undo");
        }
        return;
      }
      // 列表收缩到当前索引之外时 photo 会是 undefined — 必须在访问 photo.path 之前挡住
      if (!photo) return;
      // ── Phase 4 · 颜色标签(Ctrl/Alt + 1-5 打标, +0 清除) ──
      // ⚠️ 必须排在这一段**最前面**: 下面的分支里有 plain `0`(重置视图)与
      // `e.key >= "1" && e.key <= "5"`(打星), 排在它们后面的话 Ctrl+2 会先被星级吃掉。
      // 判定统一走 isLabelChord(与 App 的网格共用一个语义)。
      // 打标**不**调 autoNext(): 标签是二次分拣, 一前进就看不见刚打的标。
      const labelKey = e.key.toLowerCase();
      if (isLabelChord(e, labelModifier) && labelKey >= "0" && labelKey <= "5") {
        if (labelKey === "0") onLabel(photo.path, null);
        else {
          onLabel(photo.path, LABEL_ORDER[Number(labelKey) - 1]);
          popElement(labelRefs.current[Number(labelKey) - 1]);
        }
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") { handleClose(); }
      else if (e.key === "ArrowLeft") { navigateTo((cur - 1 + photos.length) % photos.length, -1); }
      else if (e.key === "ArrowRight") { navigateTo((cur + 1) % photos.length, 1); }
      else if (e.key === "=" || e.key === "+") { zoomCommand(1.25); }
      else if (e.key === "-") { zoomCommand(1 / 1.25); }
      else if (e.key === "0") { resetView(); }
      else if (e.key.toLowerCase() === "r") { rotateBy(e.shiftKey ? -90 : 90); }
      // F 焦点峰值 / H 高光阴影警告: 不抢修饰键组合
      else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        popElement(peakingBtnRef.current);
        setPeaking(!peaking);
      } else if (e.key.toLowerCase() === "h" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        popElement(clippingBtnRef.current);
        setClipping(!clipping);
      }
      // Z: 适应窗口 <-> 1:1 实际像素。不抢 Ctrl/Cmd/Alt, 免得与将来的 Ctrl+Z 撤销冲突
      else if (e.key.toLowerCase() === "z" && !e.ctrlKey && !e.metaKey && !e.altKey) { togglePixelView(); }
      else if (e.key.toLowerCase() === "j") { rateAndAdvance(photo.path, 3); }
      else if (e.key.toLowerCase() === "x") { rateAndAdvance(photo.path, 0); }
      else if (e.key >= "1" && e.key <= "5") { rateAndAdvance(photo.path, Number(e.key)); }
      else if (e.key === " ") {
        e.preventDefault();
        popElement(checkRef.current);
        onToggleSelect(photo.path);
      } // 空格: 切换勾选
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [photo, cur, photos, navigateTo, handleClose, reverseClose, onToggleSelect, togglePixelView, onUndo, onRedo, undoTargetPath, onUndoToast, onLabel, labelModifier, zoomCommand, resetView, rotateBy, rateAndAdvance, peaking, clipping, setPeaking, setClipping]);

  // Wheel zoom — 目标累加 + stiff 弹簧跟随, 离散格子变连续缩放。
  // 锚点选鼠标位置(iOS 照片同款: 指哪放大哪); 旋转时锚点公式不成立, 退回中心。
  // 缩到 <=1 时居中(重置 offset)。滚轮改过缩放就不再是 1:1(否则 Z 会陷入死循环)
  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    if (leavingRef.current) return;
    setPixelView(false);
    const target = targetRef.current;
    const next = clampScale(target.scale * wheelZoomFactor(e.deltaY, e.deltaMode));
    // 惯性滑行中滚轮: 以当前呈现位置为基准, 不跳回滑行前的目标
    const base = inertiaHandleRef.current && !inertiaHandleRef.current.done
      ? { x: presentRef.current.x, y: presentRef.current.y }
      : { x: target.x, y: target.y };
    let off: { x: number; y: number };
    if (next <= 1) {
      off = { x: 0, y: 0 };
    } else {
      const anchor = target.rot % 360 === 0 ? hoverRef.current : { x: 0, y: 0 };
      off = clampPan(anchoredOffset(anchor, base, target.scale, next), next);
    }
    syncLogical(next, off.x, off.y);
    startZoomPan("stiff", next, off.x, off.y);
  }, [clampPan, syncLogical, startZoomPan]);

  // Drag pan — 放大时可拖; 1:1 的小图 scale 可能 <1 也允许进拖拽,
  // 边界计算会把图比容器小的轴夹回 0, 拖不偏、也拖不丢。
  // 拖拽 1:1 跟手 + 越界橡皮筋; 松手带速度惯性滑行, 撞边弹簧回弹;
  // 抓住滑行中的图立即停(呈现值即新基准, 不跳)。
  const onMouseDown = (e: React.MouseEvent) => {
    if (leavingRef.current) {
      // 关闭中途点图片区 = 反悔, 长回来; 点按钮不算(关闭按钮是确认关闭)
      if (!(e.target as HTMLElement).closest("button")) reverseClose();
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (scale <= 1 && !pixelView) return;
    inertiaHandleRef.current?.stop();
    inertiaHandleRef.current = null;
    if (zoomHandleRef.current && !zoomHandleRef.current.done) {
      // 抓住正在缩放的图: 冻结在呈现值, 逻辑目标同步过来
      zoomHandleRef.current.stop();
      syncLogical(presentRef.current.scale, presentRef.current.x, presentRef.current.y);
      setDisplayScale(presentRef.current.scale);
    }
    dragRef.current = {
      startX: e.clientX, startY: e.clientY,
      ox: presentRef.current.x, oy: presentRef.current.y, dragging: true,
    };
    trackerRef.current.reset(e.clientX, e.clientY, performance.now());
    setDragging(true);
  };
  const onMouseMove = (e: React.MouseEvent) => {
    showNavOnMove();
    if (!dragRef.current.dragging) return;
    const el = imgRef.current;
    const area = areaRef.current;
    const raw = {
      x: dragRef.current.ox + (e.clientX - dragRef.current.startX),
      y: dragRef.current.oy + (e.clientY - dragRef.current.startY),
    };
    if (el && area) {
      const { maxX, maxY } = panBounds(
        { w: el.offsetWidth, h: el.offsetHeight },
        presentRef.current.scale,
        { w: area.clientWidth, h: area.clientHeight },
        targetRef.current.rot,
      );
      presentRef.current.x = rubberBandClamp(raw.x, -maxX, maxX, area.clientWidth);
      presentRef.current.y = rubberBandClamp(raw.y, -maxY, maxY, area.clientHeight);
    } else {
      presentRef.current.x = raw.x;
      presentRef.current.y = raw.y;
    }
    trackerRef.current.push(e.clientX, e.clientY, performance.now());
    writeStage();
  };
  const endDrag = () => {
    if (!dragRef.current.dragging) return;
    dragRef.current.dragging = false;
    setDragging(false);
    const el = imgRef.current;
    const area = areaRef.current;
    const p = presentRef.current;
    if (!el || !area) {
      syncLogical(targetRef.current.scale, p.x, p.y);
      return;
    }
    const { maxX, maxY } = panBounds(
      { w: el.offsetWidth, h: el.offsetHeight },
      p.scale,
      { w: area.clientWidth, h: area.clientHeight },
      targetRef.current.rot,
    );
    const v = trackerRef.current.velocity(performance.now());
    const outOfBounds = p.x < -maxX || p.x > maxX || p.y < -maxY || p.y > maxY;
    if (outOfBounds || Math.hypot(v.x, v.y) > 30) {
      inertiaHandleRef.current = animateInertia({
        from: [p.x, p.y],
        velocity: [v.x, v.y],
        bounds: [[-maxX, maxX], [-maxY, maxY]],
        onUpdate: ([x, y]) => {
          p.x = x;
          p.y = y;
          writeStage();
        },
        onRest: () => syncLogical(targetRef.current.scale, p.x, p.y),
      });
    } else {
      syncLogical(targetRef.current.scale, p.x, p.y);
    }
  };

  if (!photo) return null;
  const rating = ratings[photo.path] || 0;
  const percent = zoomPercent(displayScale, fit); // null = 图还没量出适应比例

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col overflow-hidden"
      onWheel={onWheel}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={endDrag}
      onMouseLeave={endDrag}
    >
      {/* 黑底单独一层: morph 时先压暗, 网格从底下透出来 */}
      <div ref={backdropRef} className="absolute inset-0 bg-black/95" style={{ opacity: 0 }} />
      {/* 顶部工具栏 — 可拖拽窗口 */}
      <div ref={toolbarRef} data-tauri-drag-region className="relative z-30 flex items-center justify-between px-4 py-2 flex-shrink-0 select-none" style={{ opacity: 0 }}>
        <div className="flex items-center gap-2" data-tauri-drag-region>
          <span className="text-xs text-zinc-400">{photo.fileName}</span>
          <span className="text-[10px] text-zinc-600">
            {cur + 1} / {photos.length}
            <span className="ml-2 text-amber-500/80">{photo.fileName.split(".").pop()?.toUpperCase()}</span>
            {photo.isRaw && srcKind && (
              <span
                className={`ml-2 px-1.5 py-px rounded-full text-[9px] font-medium ${
                  srcKind === "embedded"
                    ? "bg-amber-500/15 text-amber-400"
                    : "bg-emerald-500/15 text-emerald-400"
                }`}
              >
                {srcKind === "embedded" ? t("viewer.embeddedPreview") : t("viewer.fullDecode")}
              </span>
            )}
            {/* 当前缩放比例: 适应窗口时显示"适应 · 25%", 1:1 时 100% */}
            <span className="ml-2 text-zinc-500">
              {scale === 1 && !pixelView ? `${t("viewer.fitShort")}${percent !== null ? ` · ${percent}%` : ""}` : percent !== null ? `${percent}%` : ""}
            </span>
          </span>
        </div>
        <div className="flex items-center gap-1">
          {/* 勾选框 — 与缩略图多选联动, 空格键切换 */}
          <Tip label={selectedPaths.has(photo.path) ? t("viewer.unselect") : t("viewer.select")}>
          <button ref={checkRef} data-tauri-drag-region={false} onClick={() => { popElement(checkRef.current); onToggleSelect(photo.path); }}
            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
              selectedPaths.has(photo.path) ? "bg-emerald-500 border-emerald-500" : "border-zinc-500 hover:border-zinc-300"
            }`}
          >
            {selectedPaths.has(photo.path) && <span className="text-white text-[10px] font-bold leading-none">✓</span>}
          </button>
          </Tip>
          {/* 旋转按钮 — 逆时针/顺时针 */}
          <Tip label={t("viewer.rotateCCW")}>
          <button data-tauri-drag-region={false} onClick={() => rotateBy(-90)}
            className="w-8 h-8 flex items-center justify-center rounded hover:bg-zinc-800 text-zinc-400"
          ><Rotate theme="filled" size="15" strokeWidth={3} style={{ transform: "scaleX(-1)" }} /></button>
          </Tip>
          <Tip label={t("viewer.rotateCW")}>
          <button data-tauri-drag-region={false} onClick={() => rotateBy(90)}
            className="w-8 h-8 flex items-center justify-center rounded hover:bg-zinc-800 text-zinc-400"
          ><RotateOne theme="filled" size="15" strokeWidth={3} /></button>
          </Tip>
          {/* 1:1 验焦切换 — 与 Z 键同义; 点亮 = 正在 1:1, 再点回适应窗口 */}
          <Tip label={pixelView ? t("viewer.fit") : t("viewer.actual")}>
          <button data-tauri-drag-region={false} onClick={togglePixelView}
            className={`h-8 px-2 flex items-center justify-center rounded text-xs font-medium transition-colors ${
              pixelView ? "bg-zinc-700 text-white" : "hover:bg-zinc-800 text-zinc-400"
            }`}
          >1:1</button>
          </Tip>
          {/* 焦点峰值(F)/高光阴影警告(H): 点亮=开, 形变弹跳反馈 */}
          <Tip label={t("viewer.peaking")}>
          <button ref={peakingBtnRef} data-tauri-drag-region={false}
            onClick={() => { popElement(peakingBtnRef.current); setPeaking(!peaking); }}
            className={`h-8 px-2 flex items-center justify-center rounded text-[10px] font-medium transition-colors ${
              peaking ? "bg-rose-500/20 text-rose-300" : "hover:bg-zinc-800 text-zinc-400"
            }`}
          >{t("viewer.peakingShort")}</button>
          </Tip>
          <Tip label={t("viewer.clipping")}>
          <button ref={clippingBtnRef} data-tauri-drag-region={false}
            onClick={() => { popElement(clippingBtnRef.current); setClipping(!clipping); }}
            className={`h-8 px-2 flex items-center justify-center rounded text-[10px] font-medium transition-colors ${
              clipping ? "bg-red-500/20 text-red-300" : "hover:bg-zinc-800 text-zinc-400"
            }`}
          >{t("viewer.clippingShort")}</button>
          </Tip>
          {/* Phase 4 · 颜色标签 — 点亮的那个再点一次 = 清除(与星条按钮同款 toggle;
              键盘走 Ctrl/Alt + 1-5 / 0, 键盘只赋值不 toggle) */}
          {LABEL_ORDER.map((l, i) => (
            <Tip key={l} label={t(`label.${l}`)} className="flex items-center">
            <button
              ref={(el) => { labelRefs.current[i] = el; }}
              data-tauri-drag-region={false}
              onClick={() => { popElement(labelRefs.current[i]); onLabel(photo.path, labels[photo.path] === l ? null : l); }}
              className={`w-4 h-4 rounded-full border transition-opacity ${i === 0 ? "ml-2" : ""} ${
                labels[photo.path] === l
                  ? "ring-2 ring-white/80 border-white/80 opacity-100"
                  : "border-white/25 opacity-60 hover:opacity-100"
              } ${LABEL_BG[l]}`}
            />
            </Tip>
          ))}
          {/* 星级 */}
          {[1, 2, 3, 4, 5].map((s) => (
            <button key={s} ref={(el) => { starRefs.current[s - 1] = el; }} data-tauri-drag-region={false} onClick={() => rateAndAdvance(photo.path, rating === s ? 0 : s)}
              className={`text-sm px-0.5 ${s === 1 ? "ml-2" : ""} ${rating >= s ? "text-amber-400" : "text-zinc-600 hover:text-amber-500"}`}
            >★</button>
          ))}
          <button data-tauri-drag-region={false} onClick={handleClose} className="ml-3 w-8 h-8 flex items-center justify-center rounded hover:bg-zinc-800 text-zinc-400">
            <Close theme="filled" size="16" strokeWidth={3} />
          </button>
        </div>
      </div>

      {/* 图片区 — 缩略图铺底秒显, 高清图加载后淡入替换。
          外层 slideWrap 管切图位移, 内层 stage 管缩放/平移/旋转,
          缩略图与高清图同在 stage 里一起动, 不脱节。 */}
      <div
        ref={areaRef}
        className="relative z-10 flex-1 overflow-hidden select-none"
        onMouseMove={(e) => {
          // 鼠标相对"图片区中心"的坐标: 容器中心 = 图片布局盒中心(img 被 justify/items-center 居中),
          // 与锚点公式用的布局坐标同一个系
          const r = areaRef.current?.getBoundingClientRect();
          if (!r) return;
          hoverRef.current = { x: e.clientX - (r.left + r.width / 2), y: e.clientY - (r.top + r.height / 2) };
        }}
        onMouseLeave={() => { hoverRef.current = { x: 0, y: 0 }; }}   // 鼠标移出图区后按 Z → 以视图中心为锚
      >
        <div ref={slideWrapRef} className="absolute inset-0" style={{ opacity: 0 }}>
          <div ref={stageRef} className="absolute inset-0 flex items-center justify-center">
            {/* 缩略图 (秒显) */}
            {(() => {
              const thumb = thumbnails[photo.path] && thumbnails[photo.path] !== "__err__"
                ? thumbnails[photo.path]
                : fallbackThumbs[photo.path];
              return thumb && thumb !== "__err__" ? (
                <img
                  src={thumb}
                  alt=""
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-contain transition-opacity duration-300"
                  style={{ opacity: src && showSrc ? 0 : 1 }}
                />
              ) : null;
            })()}
            {/* 高清图 (preview/full, 淡入)。transform 在 stage 上, 这里不写,
                免得与弹簧直写打架; 只留 opacity 过渡。 */}
            {src ? (
              <img
                ref={imgRef}
                src={src}
                alt={photo.fileName}
                draggable={false}
                decoding="async"
                className="relative max-w-full max-h-full object-contain transition-opacity duration-300"
                // 预览图换成全解码图后 naturalWidth 变了: 仍在 1:1 就按新尺寸重算并把锚点钉住。
                // 只在"同一张图"上重锚: 换图时 lastResetPathRef 还没追上 currentPathRef, 此时
                // 该由加载 effect 去重置缩放, 这里重锚会与它竞态(理论最坏 1 帧)
                onLoad={() => {
                  measureFit();
                  syncOverlayBox();
                  if (pixelView && lastResetPathRef.current === currentPathRef.current) reapplyPixelView();
                }}
                style={{
                  cursor: dragging ? "grabbing" : scale > 1 || pixelView ? "grab" : "default",
                  opacity: showSrc ? 1 : 0,
                }}
              />
            ) : null}
            {/* 峰值/裁切叠加层: 与 img 同在 stage, transform 天然对齐;
                盒子由 syncOverlayBox 按 img 布局盒同步 */}
            <canvas
              ref={overlayBaseRef}
              className="absolute pointer-events-none"
              style={{ opacity: 0 }}
            />
            <canvas
              ref={overlayBlinkRef}
              className="absolute pointer-events-none"
              style={{ opacity: 0 }}
            />
          </div>
        </div>

        {/* 左右切换按钮 — 鼠标静止2秒淡出; morph 完成前不出现 */}
        <Tip label={t("viewer.prev")} className={`absolute left-3 top-1/2 -translate-y-1/2 z-20 transition-opacity duration-300 ${showNav && entered && !leaving ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
        <button
          onClick={(e) => { e.stopPropagation(); navigateTo((cur - 1 + photos.length) % photos.length, -1); }}
          className={`w-10 h-10 rounded-full bg-black/35 hover:bg-black/60 text-white/80 hover:text-white flex items-center justify-center transition-opacity duration-300`}
        ><Left theme="filled" size="18" strokeWidth={3} /></button>
        </Tip>
        <Tip label={t("viewer.next")} className={`absolute right-3 top-1/2 -translate-y-1/2 z-20 transition-opacity duration-300 ${showNav && entered && !leaving ? "opacity-100" : "opacity-0 pointer-events-none"}`}>
        <button
          onClick={(e) => { e.stopPropagation(); navigateTo((cur + 1) % photos.length, 1); }}
          className={`w-10 h-10 rounded-full bg-black/35 hover:bg-black/60 text-white/80 hover:text-white flex items-center justify-center transition-opacity duration-300`}
        ><Right theme="filled" size="18" strokeWidth={3} /></button>
        </Tip>
      </div>

      {/* 底部提示 */}
      <div ref={footerRef} className="relative z-30 flex items-center justify-center gap-3 py-2 flex-shrink-0 text-[10px] text-zinc-600" style={{ opacity: 0 }}>
        <span>{t("viewer.nav")}</span>
        <span>{t("viewer.zoom")}</span>
        <span>{t("viewer.actual")}</span>
        <span>{t("viewer.pan")}</span>
        <span>{t("viewer.reset")}</span>
        <span>{t("viewer.rotate")}</span>
        <span>{t("viewer.rate")}</span>
        <span>{t("viewer.peakingHint")}</span>
      </div>

      {/* 共享元素克隆图: fixed 定位, 盒子在卡片 rect 与 contain rect 间 morph。
          pointer-events-none, 不挡任何交互; morph 落定即卸载。 */}
      {cloneVisible && cloneSrc && (
        <div
          ref={cloneRef}
          className="fixed left-0 top-0 z-20 overflow-hidden pointer-events-none"
          style={(() => {
            const { from, to, p } = morphRef.current;
            const r = from && to ? interpRect(from, to, p) : { x: 0, y: 0, w: 0, h: 0 };
            return { width: r.w, height: r.h, borderRadius: lerp(8, 0, clamp01(p)), transform: `translate(${r.x}px, ${r.y}px)` };
          })()}
        >
          <img src={cloneSrc} alt="" draggable={false} className="w-full h-full object-cover" />
        </div>
      )}
    </div>
  );
}
