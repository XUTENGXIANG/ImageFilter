// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile

import com.imagefilter.mobile.ui.PointerVelocityTracker
import com.imagefilter.mobile.ui.SwipeDirection
import com.imagefilter.mobile.ui.decideSwipeRelease
import com.imagefilter.mobile.ui.swipeBackCardAlpha
import com.imagefilter.mobile.ui.swipeBackCardProgress
import com.imagefilter.mobile.ui.swipeBackCardScale
import com.imagefilter.mobile.ui.swipeBadgeScale
import com.imagefilter.mobile.ui.swipeCardRotationDeg
import com.imagefilter.mobile.ui.swipeFlyOutTargetPx
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 滑卡物理: 松手判定看**动量投影**(位移 + 速度), 不是只看位移。
 * 阈值取 270px(1080px 屏宽的 25%)。
 */
class SwipePhysicsTest {

    private val threshold = 270f

    @Test
    fun slow_drag_past_threshold_still_decides() {
        // 旧行为不变: 慢慢拖过线、静止松手 → 决策。
        assertEquals(SwipeDirection.Right, decideSwipeRelease(300f, 0f, threshold).direction)
        assertEquals(SwipeDirection.Left, decideSwipeRelease(-300f, 0f, threshold).direction)
    }

    @Test
    fun fast_flick_from_short_drag_decides() {
        // 快甩一小段: 位移没过线, 投影被速度推过线。
        assertEquals(SwipeDirection.Right, decideSwipeRelease(60f, 1600f, threshold).direction)
        assertEquals(SwipeDirection.Left, decideSwipeRelease(-60f, -1600f, threshold).direction)
    }

    @Test
    fun flicking_back_cancels_a_drag_past_threshold() {
        // 拖过线又往回甩 = 反悔, 不许决策(旧的纯位移判定会误判)。
        assertNull(decideSwipeRelease(320f, -1600f, threshold).direction)
        assertNull(decideSwipeRelease(-320f, 1600f, threshold).direction)
    }

    @Test
    fun small_jitter_does_not_decide() {
        assertNull(decideSwipeRelease(20f, 100f, threshold).direction)
        assertNull(decideSwipeRelease(0f, 0f, threshold).direction)
        // 速度低于下限时不单独触发: 采样噪声不算甩。
        assertNull(decideSwipeRelease(240f, 200f, threshold).direction)
    }

    @Test
    fun projection_is_reported() {
        val r = decideSwipeRelease(100f, 1000f, threshold)
        assertEquals(280f, r.projectedPx, 0.01f)
        assertEquals(SwipeDirection.Right, r.direction)
    }

    @Test
    fun zero_threshold_never_decides() {
        assertNull(decideSwipeRelease(9999f, 9999f, 0f).direction)
    }

    @Test
    fun fly_out_target_is_off_screen_in_the_right_direction() {
        assertTrue(swipeFlyOutTargetPx(SwipeDirection.Right, 1080f) > 1080f)
        assertTrue(swipeFlyOutTargetPx(SwipeDirection.Left, 1080f) < -1080f)
        // 屏宽异常时方向仍然对。
        assertTrue(swipeFlyOutTargetPx(SwipeDirection.Right, 0f) > 0f)
    }

    @Test
    fun back_card_progress_is_clamped_and_monotonic() {
        assertEquals(0f, swipeBackCardProgress(0f, threshold), 0.001f)
        assertEquals(0.5f, swipeBackCardProgress(135f, threshold), 0.001f)
        assertEquals(1f, swipeBackCardProgress(9999f, threshold), 0.001f)
        assertEquals(0.94f, swipeBackCardScale(0f), 0.001f)
        assertEquals(1f, swipeBackCardScale(1f), 0.001f)
        assertEquals(0.72f, swipeBackCardAlpha(0f), 0.001f)
        assertEquals(1f, swipeBackCardAlpha(1f), 0.001f)
    }

    @Test
    fun badge_scale_pops_past_threshold() {
        assertTrue(swipeBadgeScale(0.5f) < swipeBadgeScale(1f))
        assertTrue(swipeBadgeScale(1f) > 1f)
        assertEquals(1f, swipeBadgeScale(2f), 0.001f)
    }

    @Test
    fun rotation_is_clamped() {
        assertEquals(14f, swipeCardRotationDeg(99999f), 0.001f)
        assertEquals(-14f, swipeCardRotationDeg(-99999f), 0.001f)
    }

    @Test
    fun velocity_tracker_measures_recent_motion() {
        val t = PointerVelocityTracker()
        t.add(0, 0f, 0f)
        t.add(50, 50f, 10f)
        t.add(100, 100f, 20f)
        assertEquals(1000f, t.velocityX(100), 1f)
        assertEquals(200f, t.velocityY(100), 1f)
    }

    @Test
    fun velocity_tracker_ignores_held_still_release() {
        val t = PointerVelocityTracker()
        t.add(0, 0f, 0f)
        t.add(50, 100f, 0f)
        // 按住不动 500ms 再松手: 不算甩。
        assertEquals(0f, t.velocityX(550), 0.001f)
    }

    @Test
    fun velocity_tracker_uses_recent_window_not_whole_drag() {
        val t = PointerVelocityTracker()
        t.add(0, 0f, 0f)
        t.add(50, 200f, 0f) // 先快
        t.add(150, 210f, 0f) // 后慢(犹豫)
        t.add(200, 215f, 0f)
        // 最近窗口速度远低于全程平均。
        assertTrue(t.velocityX(200) < 300f)
    }

    @Test
    fun velocity_tracker_rejects_bad_samples() {
        val t = PointerVelocityTracker()
        t.add(100, 0f, 0f)
        t.add(100, 500f, 0f) // 同一时刻: 丢弃
        t.add(50, 900f, 0f) // 时间倒退: 丢弃
        assertEquals(0f, t.velocityX(100), 0.001f)
    }
}
