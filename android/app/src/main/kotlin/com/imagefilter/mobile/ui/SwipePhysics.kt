// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile.ui

import kotlin.math.abs
import kotlin.math.sign

// ── 滑卡物理(纯函数: 与 Compose / 安卓运行时无关, 每条都有 JVM 单测) ────────────────
//
// 旧判定只看松手时的位移(屏宽 25%): 快甩一小段不算数、拖过线再甩回来也算数,
// 两者都和手指的真实意图相反。iOS 的做法是**动量投影**: 松手速度决定卡片
// "本来会滑到哪", 用那个投影落点判决策; 飞出/回弹都继承松手速度, 不从静止起步。
//
// 语义(这一滑写什么)不在这里 —— 在 Swipe.kt 的 decideSwipe。这里只回答
// "松手这一刻, 卡片该飞出去还是弹回来, 往哪飞"。

/**
 * 动量投影的时间常数(秒): 投影落点 = 位移 + 速度 × 它。
 *
 * 取 0.18s: 一次 1500px/s 的快甩(约 550dp/s, 单手拇指常见速度)投影 +270px,
 * 刚好约等于 1080px 屏宽的 25% 阈值 —— 也就是"甩得够快, 不必拖满全程"。
 * 太大则轻碰误判, 太小则快甩还要拖很远。
 */
const val SWIPE_PROJECTION_SECONDS = 0.18f

/**
 * 速度判定下限(px/s): 低于它的"速度"多半是采样噪声 / 手指离屏的抖动,
 * 不许单独触发决策。位移判定不受它影响(慢慢拖过线照样算数)。
 */
const val SWIPE_MIN_FLING_PX_PER_SEC = 220f

/** 飞出目标: 屏宽的这个倍数之外(整张卡离开屏幕, 不是只露个边)。 */
const val SWIPE_FLY_OUT_WIDTHS = 1.15f

/** 一次松手的结论。 */
data class SwipeRelease(
    /** 非 null = 决策方向(飞出); null = 回弹, 这一次不做决策。 */
    val direction: SwipeDirection?,
    /** 动量投影落点(px): 位移 + 速度 × [SWIPE_PROJECTION_SECONDS]。 */
    val projectedPx: Float,
)

/**
 * 松手判定: **投影落点**过阈值才决策, 不是松手位移过阈值。
 *
 * 四个象限都对得上手指意图:
 *   · 慢拖过线、静止松手 → 投影 = 位移 → 决策(旧行为不变);
 *   · 快甩一小段 → 投影被速度推过线 → 决策(旧行为漏判);
 *   · 拖过线又往回甩 → 投影被拉回线内 → 回弹(旧行为误判, 用户明明反悔了);
 *   · 轻碰小抖 → 速度低于下限且位移没过线 → 回弹。
 *
 * 反向速度只能**取消**一次决策, 不能在位移几乎为零时凭空造一次:
 * 位移与速度反号且 |位移| 还很小时, 投影落点本身会说话(它在速度那一侧),
 * 那正是"往回甩"的真实意图, 所以不额外设闸 —— 闸只设在速度下限上。
 */
fun decideSwipeRelease(
    dragPx: Float,
    velocityPxPerSec: Float,
    thresholdPx: Float,
): SwipeRelease {
    if (thresholdPx <= 0f) return SwipeRelease(null, dragPx)
    val effectiveVelocity =
        if (abs(velocityPxPerSec) < SWIPE_MIN_FLING_PX_PER_SEC) 0f else velocityPxPerSec
    val projected = dragPx + effectiveVelocity * SWIPE_PROJECTION_SECONDS
    val direction = when {
        projected >= thresholdPx -> SwipeDirection.Right
        projected <= -thresholdPx -> SwipeDirection.Left
        else -> null
    }
    return SwipeRelease(direction, projected)
}

/** 飞出终点(px): 往 [direction] 那一侧飞出屏外。屏宽非正时退化为一个大数, 保证方向对。 */
fun swipeFlyOutTargetPx(direction: SwipeDirection, screenWidthPx: Float): Float {
    val width = if (screenWidthPx > 0f) screenWidthPx else 1080f
    val magnitude = width * SWIPE_FLY_OUT_WIDTHS
    return if (direction == SwipeDirection.Right) magnitude else -magnitude
}

/**
 * 后面那张卡的跟随进度: 当前卡拖得越远, 它越接近"正式登场"的大小与不透明度。
 *
 * 返回 0..1(0 = 静止轮廓, 1 = 完全就位)。用阈值归一: 拖到决策线时它正好就位,
 * 松手飞出后新卡不跳变。超过阈值钳在 1, 不许继续放大过头。
 */
fun swipeBackCardProgress(dragPx: Float, thresholdPx: Float): Float {
    if (thresholdPx <= 0f) return 0f
    return (abs(dragPx) / thresholdPx).coerceIn(0f, 1f)
}

/** 后卡缩放: 静止 0.94 → 就位 1.0。 */
fun swipeBackCardScale(progress: Float): Float = 0.94f + 0.06f * progress.coerceIn(0f, 1f)

/** 后卡不透明度: 静止 0.72 → 就位 1.0。 */
fun swipeBackCardAlpha(progress: Float): Float = 0.72f + 0.28f * progress.coerceIn(0f, 1f)

/**
 * 决策角标的缩放: 随拖动长大, 过线时轻微过冲到 1.08 再落回 ——
 * "过线了"除了触觉, 眼睛也要看得见那一下。progress = |位移|/阈值, 可大于 1。
 */
fun swipeBadgeScale(progress: Float): Float = when {
    progress <= 0f -> 0.8f
    progress < 1f -> 0.8f + 0.28f * progress
    progress < 1.25f -> 1.08f
    else -> 1.0f
}

/**
 * 指针速度估计器: 只看最近 [windowMs] 内的采样, 用首尾差分。
 *
 * 为什么不用全部采样: 手指先快后慢(拖到线边犹豫)时, 全程平均速度会把
 * "已经停住了"说成"还在甩", 松手误飞。窗口 100ms 与 iOS 的手势速度
 * 估计同量级。按住不动再松手: 最后一段采样位置不变 → 速度 ≈ 0,
 * 投影 = 位移, 不会凭空飞出去。
 *
 * 纯逻辑(时间由调用方喂进来), JVM 可测。采样数有硬顶, 长拖不攒内存。
 */
class PointerVelocityTracker(
    private val windowMs: Long = 100L,
    private val maxSamples: Int = 24,
) {
    private data class Sample(val timeMs: Long, val x: Float, val y: Float)

    private val samples = ArrayDeque<Sample>()

    fun reset() = samples.clear()

    fun add(timeMs: Long, x: Float, y: Float) {
        // 时间倒退/重复的采样直接丢: 除以 0 或负时间会造出假速度。
        val last = samples.lastOrNull()
        if (last != null && timeMs <= last.timeMs) return
        samples.addLast(Sample(timeMs, x, y))
        while (samples.size > maxSamples) samples.removeFirst()
        prune(timeMs)
    }

    private fun prune(nowMs: Long) {
        while (samples.size > 2 && nowMs - samples.first().timeMs > windowMs) {
            samples.removeFirst()
        }
    }

    /** 当前水平速度(px/s)。采样不足或时间跨度太短时给 0(不猜)。 */
    fun velocityX(nowMs: Long): Float = velocity(nowMs) { it.x }

    /** 当前垂直速度(px/s)。 */
    fun velocityY(nowMs: Long): Float = velocity(nowMs) { it.y }

    private fun velocity(nowMs: Long, axis: (Sample) -> Float): Float {
        prune(nowMs)
        if (samples.size < 2) return 0f
        val first = samples.first()
        val last = samples.last()
        // 手指停住超过窗口再松手: 最后采样已过期, 速度归零(按住不动不算甩)。
        if (nowMs - last.timeMs > windowMs) return 0f
        val dtMs = last.timeMs - first.timeMs
        if (dtMs < 16L) return 0f
        return (axis(last) - axis(first)) * 1000f / dtMs.toFloat()
    }
}

/** 旋转角(度): 跟位移成正比并钳住, 甩得再远也不许卡片转成风车。 */
fun swipeCardRotationDeg(dragPx: Float): Float =
    (dragPx / 60f).coerceIn(-14f, 14f)

/** 飞出/回弹时垂直方向的跟随系数: 卡片带一点手指的纵向动量, 但不许飘出屏幕。 */
const val SWIPE_VERTICAL_FOLLOW = 0.35f

/** 符号工具: 方向 → +1/-1。 */
fun SwipeDirection.sign(): Float = if (this == SwipeDirection.Right) 1f else -1f

/** 两个浮点是否同号(0 算同号): 速度与位移是否在互相帮忙。 */
internal fun sameSign(a: Float, b: Float): Boolean = a == 0f || b == 0f || sign(a) == sign(b)
