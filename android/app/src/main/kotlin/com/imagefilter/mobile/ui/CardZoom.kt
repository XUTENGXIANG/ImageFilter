// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile.ui

import kotlin.math.hypot

// ── 滑卡卡片缩放(纯函数: 与 Compose / 安卓运行时无关, 每条都有 JVM 单测) ──────────
//
// 坐标系: 偏移与锚点都以**手势区中心**为原点(px)。卡片以中心为缩放原点
// (graphicsLayer 默认 transformOrigin = 中心), 所以锚点公式是:
//   offset' = centroid − (centroid − offset) × (scale' / scale)
// 含义: 捏合前位于双指中心之下的那个照片点, 捏合后仍在双指中心之下 ——
// 手指捏住哪儿, 哪儿就不动, 这是 iOS 照片缩放的跟手感来源。
//
// 边界两档:
//   · 手势进行中允许**橡皮筋过冲**(缩到 0.8x / 放到 9.6x), 手指能把卡片
//     捏过界一点点, 松手由 [zoomSettleTarget] 弹簧拉回 —— 硬钳在边界上
//     会让手指和画面脱节(手指还在动, 画面冻住);
//   · 落定态严格 [1x, 8x](8x 上界的理由见 ViewerState.MAX_SCALE:
//     预览档最长边 2048px, 再大只是插值)。
// 平移边界按手势区尺寸钳: 放大后卡片边缘不许越过手势区边缘太多 ——
// 偏移上界 = (scale − 1) × 尺寸 / 2, 即放大出来的那圈正好贴边。

/** 捏合进行中允许缩到的下界(橡皮筋, 松手回 1x)。 */
const val ZOOM_PINCH_MIN_SCALE = 0.8f

/** 捏合进行中允许放到的上界(橡皮筋, 松手回 8x)。 */
const val ZOOM_PINCH_MAX_SCALE = 9.6f

/** 落定上界(与 ViewerState 的 MAX_SCALE 同一档)。 */
const val ZOOM_MAX_SCALE = 8f

/** 双击放大的目标倍率(与查看器 toggleDoubleTap 同一档)。 */
const val ZOOM_DOUBLE_TAP_SCALE = 2f

/** 松手时低于这个倍率就回 1x 恢复滑卡(捏到 1.02x 不该把人困在查看态)。 */
const val ZOOM_SETTLE_MIN_SCALE = 1.05f

/** 双击判定: 两次点按间隔上界(ms)。 */
const val DOUBLE_TAP_MAX_INTERVAL_MS = 300L

/** 双击判定: 两次点按距离上界(px, 约 40dp)。 */
const val DOUBLE_TAP_MAX_DISTANCE_PX = 120f

/** 把偏移钳进当前倍率允许的范围(卡片边缘贴手势区边缘为止)。 */
fun clampZoomOffset(mode: ViewerMode, viewWidthPx: Float, viewHeightPx: Float): ViewerMode {
    if (mode.scale <= 1f) return ViewerMode(mode.scale, 0f, 0f)
    val maxX = (mode.scale - 1f) * viewWidthPx / 2f
    val maxY = (mode.scale - 1f) * viewHeightPx / 2f
    return mode.copy(
        offsetX = mode.offsetX.coerceIn(-maxX, maxX),
        offsetY = mode.offsetY.coerceIn(-maxY, maxY),
    )
}

/**
 * 以锚点为中心缩放一档。[centroidX]/[centroidY] 是双指中心(或双击点)
 * 相对手势区中心的坐标。倍率钳在橡皮筋区间, 偏移随锚点公式走并钳边。
 */
fun anchoredZoom(
    mode: ViewerMode,
    zoomFactor: Float,
    centroidX: Float,
    centroidY: Float,
    viewWidthPx: Float,
    viewHeightPx: Float,
): ViewerMode {
    if (zoomFactor <= 0f || mode.scale <= 0f) return mode
    val newScale = (mode.scale * zoomFactor)
        .coerceIn(ZOOM_PINCH_MIN_SCALE, ZOOM_PINCH_MAX_SCALE)
    val ratio = newScale / mode.scale
    val zoomed = ViewerMode(
        scale = newScale,
        offsetX = centroidX - (centroidX - mode.offsetX) * ratio,
        offsetY = centroidY - (centroidY - mode.offsetY) * ratio,
    )
    return clampZoomOffset(zoomed, viewWidthPx, viewHeightPx)
}

/** 放大态单指平移(钳边; 1x 时偏移恒为 0)。 */
fun panZoom(
    mode: ViewerMode,
    dx: Float,
    dy: Float,
    viewWidthPx: Float,
    viewHeightPx: Float,
): ViewerMode = clampZoomOffset(
    mode.copy(offsetX = mode.offsetX + dx, offsetY = mode.offsetY + dy),
    viewWidthPx,
    viewHeightPx,
)

/**
 * 双击目标: 放大态 → 回 1x; 1x → 以点击点为锚放大到 [ZOOM_DOUBLE_TAP_SCALE]。
 * 点击点相对手势区中心传入。
 */
fun doubleTapZoomTarget(
    mode: ViewerMode,
    tapX: Float,
    tapY: Float,
    viewWidthPx: Float,
    viewHeightPx: Float,
): ViewerMode = if (isViewingMode(mode)) {
    resetView()
} else {
    anchoredZoom(
        mode = resetView(),
        zoomFactor = ZOOM_DOUBLE_TAP_SCALE,
        centroidX = tapX,
        centroidY = tapY,
        viewWidthPx = viewWidthPx,
        viewHeightPx = viewHeightPx,
    )
}

/**
 * 松手落定目标: 橡皮筋过冲拉回落定区间; 低于 [ZOOM_SETTLE_MIN_SCALE]
 * 直接回 1x(恢复滑卡), 高于上界钳到上界, 其余停留在放大态只钳偏移。
 */
fun zoomSettleTarget(mode: ViewerMode, viewWidthPx: Float, viewHeightPx: Float): ViewerMode =
    when {
        mode.scale < ZOOM_SETTLE_MIN_SCALE -> resetView()
        mode.scale > ZOOM_MAX_SCALE ->
            clampZoomOffset(mode.copy(scale = ZOOM_MAX_SCALE), viewWidthPx, viewHeightPx)
        else -> clampZoomOffset(mode, viewWidthPx, viewHeightPx)
    }

/** 两次点按算不算双击(间隔 + 距离双闸, 防两次独立轻点误触发)。 */
fun isDoubleTap(
    prevTimeMs: Long,
    prevX: Float,
    prevY: Float,
    timeMs: Long,
    x: Float,
    y: Float,
): Boolean {
    val dt = timeMs - prevTimeMs
    if (dt <= 0L || dt > DOUBLE_TAP_MAX_INTERVAL_MS) return false
    return hypot(x - prevX, y - prevY) <= DOUBLE_TAP_MAX_DISTANCE_PX
}
