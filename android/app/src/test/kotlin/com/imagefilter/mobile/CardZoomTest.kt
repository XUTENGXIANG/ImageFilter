// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile

import com.imagefilter.mobile.ui.ViewerMode
import com.imagefilter.mobile.ui.anchoredZoom
import com.imagefilter.mobile.ui.clampZoomOffset
import com.imagefilter.mobile.ui.doubleTapZoomTarget
import com.imagefilter.mobile.ui.isDoubleTap
import com.imagefilter.mobile.ui.panZoom
import com.imagefilter.mobile.ui.resetView
import com.imagefilter.mobile.ui.zoomSettleTarget
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 滑卡缩放数学: 锚点不动、边界钳制、松手落定、双击判定。
 * 手势区取 1000×1600px, 锚点/偏移都相对中心。
 */
class CardZoomTest {

    private val w = 1000f
    private val h = 1600f

    @Test
    fun pinch_keeps_point_under_centroid_fixed() {
        // 锚点在中心右侧 200px: 放大 2x 后, 该照片点仍应在锚点之下。
        // 照片点坐标(未缩放系) = (centroid − offset) / scale, 前后应相等。
        val before = resetView()
        val after = anchoredZoom(before, 2f, 200f, -100f, w, h)
        assertEquals(2f, after.scale, 0.001f)
        assertEquals(
            (200f - before.offsetX) / before.scale,
            (200f - after.offsetX) / after.scale,
            0.001f,
        )
        assertEquals(
            (-100f - before.offsetY) / before.scale,
            (-100f - after.offsetY) / after.scale,
            0.001f,
        )
    }

    @Test
    fun pinch_at_center_does_not_drift() {
        val after = anchoredZoom(resetView(), 3f, 0f, 0f, w, h)
        assertEquals(0f, after.offsetX, 0.001f)
        assertEquals(0f, after.offsetY, 0.001f)
    }

    @Test
    fun pinch_rubber_bands_past_bounds_but_settles_back() {
        // 捏过上界: 进行中允许 9.6x 橡皮筋, 松手落定回 8x。
        val over = anchoredZoom(ViewerMode(8f, 0f, 0f), 2f, 0f, 0f, w, h)
        assertEquals(9.6f, over.scale, 0.001f)
        assertEquals(8f, zoomSettleTarget(over, w, h).scale, 0.001f)
        // 捏到 1x 以下: 进行中 0.8x, 松手回 1x 且偏移清零(恢复滑卡)。
        val under = anchoredZoom(resetView(), 0.5f, 100f, 0f, w, h)
        assertEquals(0.8f, under.scale, 0.001f)
        assertEquals(resetView(), zoomSettleTarget(under, w, h))
    }

    @Test
    fun settle_below_threshold_returns_to_swipe() {
        // 捏到 1.02x 松手: 回 1x, 不把人困在查看态。
        assertEquals(resetView(), zoomSettleTarget(ViewerMode(1.02f, 5f, 5f), w, h))
        // 1.2x 是认真放大: 停留在放大态。
        assertEquals(1.2f, zoomSettleTarget(ViewerMode(1.2f, 0f, 0f), w, h).scale, 0.001f)
    }

    @Test
    fun pan_clamps_at_card_edge() {
        // 2x 时偏移上界 = (2−1)×1000/2 = 500, 平移再多也贴边停住。
        val panned = panZoom(ViewerMode(2f, 0f, 0f), 9999f, -9999f, w, h)
        assertEquals(500f, panned.offsetX, 0.001f)
        assertEquals(-800f, panned.offsetY, 0.001f)
        // 1x 平移无意义: 偏移恒 0(单指在 1x 是滑卡, 不是平移)。
        assertEquals(0f, panZoom(resetView(), 100f, 100f, w, h).offsetX, 0.001f)
    }

    @Test
    fun clamp_offset_scales_with_zoom() {
        val clamped = clampZoomOffset(ViewerMode(3f, 5000f, 0f), w, h)
        assertEquals(1000f, clamped.offsetX, 0.001f)
    }

    @Test
    fun double_tap_zooms_to_tap_point_and_back() {
        val zoomed = doubleTapZoomTarget(resetView(), 200f, 0f, w, h)
        assertEquals(2f, zoomed.scale, 0.001f)
        // 点击点之下的照片点放大后仍在点击点之下。
        assertEquals(200f, (200f - zoomed.offsetX) / zoomed.scale, 0.001f)
        // 放大态再双击: 无论点哪儿都回 1x。
        assertEquals(resetView(), doubleTapZoomTarget(zoomed, -300f, 400f, w, h))
    }

    @Test
    fun double_tap_at_corner_clamps_offset() {
        // 点在角上放大: 偏移被钳边, 卡片不飘出界。
        val zoomed = doubleTapZoomTarget(resetView(), 500f, 800f, w, h)
        assertEquals(-500f, zoomed.offsetX, 0.001f)
        assertEquals(-800f, zoomed.offsetY, 0.001f)
    }

    @Test
    fun double_tap_detection_needs_time_and_distance() {
        assertTrue(isDoubleTap(1000L, 100f, 100f, 1250L, 130f, 110f))
        // 间隔太久: 两次独立轻点。
        assertFalse(isDoubleTap(1000L, 100f, 100f, 1400L, 100f, 100f))
        // 距离太远: 不是同一点的双击。
        assertFalse(isDoubleTap(1000L, 100f, 100f, 1100L, 400f, 100f))
        // 时间倒退不算。
        assertFalse(isDoubleTap(1000L, 100f, 100f, 900L, 100f, 100f))
    }
}
