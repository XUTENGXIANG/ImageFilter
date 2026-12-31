// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile

import com.imagefilter.mobile.ui.Decision
import com.imagefilter.mobile.ui.DesktopRating
import com.imagefilter.mobile.ui.KEEP_BLIND_MESSAGE
import com.imagefilter.mobile.ui.KEEP_STARS
import com.imagefilter.mobile.ui.REJECT_STARS
import com.imagefilter.mobile.ui.SWIPE_THRESHOLD_FRACTION
import com.imagefilter.mobile.ui.SwipeAction
import com.imagefilter.mobile.ui.SwipeConfig
import com.imagefilter.mobile.ui.SwipeDirection
import com.imagefilter.mobile.ui.SyncState
import com.imagefilter.mobile.ui.actionWord
import com.imagefilter.mobile.ui.decideSwipe
import com.imagefilter.mobile.ui.swipeDirectionFor
import com.imagefilter.mobile.ui.swipeLegend
import com.imagefilter.mobile.ui.swipeThresholdPx
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 滑卡**语义**的 JVM 单测 —— 本任务最要紧的一段。
 *
 * 为什么全押在这里: 这一页的手势在真机上很难复现(而且手势细节计划里明说可能调), 但语义
 * **一条都不许动**。所以把"这一滑到底写什么"做成纯函数, 在这儿把它钉死; 手势那一层只负责
 * 把像素翻译成 [SwipeDirection]。
 *
 * 三层断言, 每一层都**故意**用不同的角度, 免得某一条能因为别的原因恰好通过:
 *   ① **逐条点名**(下面那一大串): 期望值一个个手写在断言里, 不与实现共用任何辅助函数;
 *   ② **全矩阵不变量**(56 行 = 7 种起始星级 × 4 种起始色标 × 2 个动作; 色标那一维是
 *      兼容维度 —— 滑卡恒只写星级, 起始带着旧色标也不许被它改动或重发):
 *      每一行都断言那几条规矩(保留绝不降级 / unchanged 与"真的什么都没变"必须互为充要);
 *   ③ **分支计数**(数出 unchanged 的行数, 算术写在注释里): 这是防"假绿"的那一条 ——
 *      一个只跑得到一支的循环、或者一个空矩阵, 都会让前两层安静地通过。
 *
 * ⚠️ **夹具必须说清"电脑上这一张是什么"**([DesktopRating]): 本文件的两层矩阵测的是**知道**的
 * 世界里的语义(`at()` 把 `rating = null` 说成"电脑上确实没有星级"), 而"不知道"那一支有它
 * 自己的整张矩阵([no_row_of_the_matrix_writes_anything_when_the_desktop_rating_is_unknown])。
 * 两边混在一个夹具里, "降级"那条口子就会被另一边掩盖 —— 这正是本轮要修的 bug 的形状。
 *
 * ⚠️ 这里测不到: 真实的手势跟手感、卡片动画、以及"双指捏合不与单指拖动抢事件"(没有设备,
 * 也不为它引 Compose UI 测试依赖) —— 见报告里的 UNVERIFIED 清单。
 */
class SwipeTest {

    /** 规范路径的典型形态: 反斜杠 + 中文(与其它测试同一份形状)。 */
    private val p = "D:\\照片\\a.jpg"

    /**
     * 一张照片当前的意图(只给语义关心的三个字段), **而且声明电脑上就是这个星级**。
     *
     * `rating = null` 在这里的意思因此是"电脑上**确实**没有星级"([DesktopRating.Unrated]) ——
     * 不是"这台手机不知道"。这个区别是本轮修的那个静默降级口子的全部要害。
     */
    private fun at(rating: Int? = null, label: String? = null, clearLabel: Boolean = false) =
        Decision(
            path = p,
            rating = rating,
            label = label,
            clearLabel = clearLabel,
            desktopRating = rating?.let { DesktopRating.Rated(it) } ?: DesktopRating.Unrated,
        )

    /**
     * 同一张照片, 但这台手机**不知道**电脑上是几星(读取失败 / 部分回报 / 从来没读过)。
     *
     * `rating` 非 null 时表示"这台手机上有一份本地意图", 而**电脑上是什么仍然不知道** ——
     * 这两种"知道"是两件事(见 decideSwipe 规矩 2′)。
     */
    private fun blind(rating: Int? = null, label: String? = null) =
        Decision(path = p, rating = rating, label = label, desktopRating = DesktopRating.Unknown)

    // ── ① 逐条点名: 规格 §8.2 那张表 ────────────────────────────────────────

    @Test
    fun the_default_mapping_is_left_reject_right_keep() {
        // 规格 §8.2: 左滑 = 废弃(0★), 右滑 = 保留(3★), 与桌面端 X / J 对齐。
        assertEquals(SwipeAction.Reject, SwipeConfig().actionFor(SwipeDirection.Left))
        assertEquals(SwipeAction.Keep, SwipeConfig().actionFor(SwipeDirection.Right))
        assertEquals(3, KEEP_STARS)
        assertEquals(0, REJECT_STARS)
    }

    @Test
    fun keep_on_an_unrated_photo_writes_three_stars() {
        val o = decideSwipe(at(), SwipeAction.Keep)
        assertEquals(3, o.rating)
        assertFalse(o.unchanged)
        assertNull("没有需要解释的事", o.message)
    }

    @Test
    fun keep_upgrades_a_previously_rejected_photo() {
        // 0 星是**明确的废弃**(桌面端 X 键)。用户改主意右滑, 语义上该变回"保留",
        // 而不是继续 0 星 —— 否则右滑就成了"什么都不做"。
        val o = decideSwipe(at(rating = 0), SwipeAction.Keep)
        assertEquals(3, o.rating)
        assertFalse(o.unchanged)
    }

    @Test
    fun keep_never_downgrades_a_five_star_photo() {
        // 本设计里最容易写错、后果最严重的一条: 无条件写 3 会把桌面端给的 5 星**静默降成** 3 星。
        val o = decideSwipe(at(rating = 5), SwipeAction.Keep)
        assertNull("已有 ≥1 星时, 连一个星级值都不许发出去(发了就是把 5 改成 3)", o.rating)
        assertTrue("必须告诉用户这一滑没有改星级", o.unchanged)
        assertEquals("已保留 · 保持 5★", o.message)
    }

    @Test
    fun keep_never_downgrades_a_four_star_photo() {
        val o = decideSwipe(at(rating = 4), SwipeAction.Keep)
        assertNull(o.rating)
        assertTrue(o.unchanged)
        assertEquals("已保留 · 保持 4★", o.message)
    }

    @Test
    fun keep_does_not_rewrite_one_or_two_stars_either() {
        // "保留"不是"改成 3 星": 只有 0 星(明确的废弃)才会被右滑改回 3 星。
        for (r in listOf(1, 2)) {
            val o = decideSwipe(at(rating = r), SwipeAction.Keep)
            assertNull("$r 星不许被改写成任何值", o.rating)
            assertTrue("$r 星这一滑不产生写入", o.unchanged)
            assertEquals("已保留 · 保持 $r★", o.message)
        }
    }

    @Test
    fun reject_sets_zero_stars_even_when_it_was_five() {
        // 左滑是**用户显式动作**, 允许降级 —— 与"保留不降级"不矛盾:
        // 后者是含糊的"留着", 前者是明确地说"我不要这张"。
        val o = decideSwipe(at(rating = 5), SwipeAction.Reject)
        assertEquals(0, o.rating)
        assertFalse(o.unchanged)
    }

    @Test
    fun reject_on_an_unrated_photo_still_writes_zero() {
        // null 与 0 是两件事: null = 手机上还没定过。左滑是明确的"废弃", 必须写下 0
        // (把它当成"已经是 0 了"会让这个操作静默失败)。
        val o = decideSwipe(at(rating = null), SwipeAction.Reject)
        assertEquals(0, o.rating)
        assertFalse(o.unchanged)
    }

    @Test
    fun reject_on_an_already_rejected_photo_writes_nothing_and_says_so() {
        val o = decideSwipe(at(rating = 0), SwipeAction.Reject)
        assertNull(o.rating)
        assertTrue(o.unchanged)
        assertEquals("已废弃 · 本来就是 0★", o.message)
        assertNotNull("不写就必须说清为什么(否则用户以为这一下没生效)", o.message)
    }

    @Test
    fun swipe_never_carries_an_existing_label_into_the_new_intent() {
        // 滑卡恒只写星级: 电脑上原有的色标(远端读回来的那份)不随新意图重发 ——
        // 发出去的 label 是 null = "不动", 电脑上那个色标原样留着, 不是被清掉。
        val current = at(rating = null, label = "purple")
        val o = decideSwipe(current, SwipeAction.Keep)
        assertEquals(3, o.rating)
        val after = o.applyTo(current)
        assertNull("新意图恒不带色标", after.label)
        assertNull("发给电脑的那一项也不带", after.toDto().label)
        assertFalse("更不许偷偷把'删色标'这条命令置上", after.clearLabel)
    }

    @Test
    fun swipe_keeps_a_pending_label_decision_instead_of_cancelling_it() {
        // 兼容: 旧版本留下的待同步色标决定(还没被电脑确认)挂在当前意图上时,
        // 一次滑卡没有资格把它取消 —— 取消掉就是**静默丢掉用户已经做出的意图**,
        // 它必须跟着这次写入一起 flush 出去。
        val pendingLabel = at(rating = null, label = "green").copy(sync = SyncState.UNSYNCED)
        val kept = decideSwipe(pendingLabel, SwipeAction.Reject).applyTo(pendingLabel)
        assertEquals(0, kept.rating)
        assertEquals("待同步的旧色标原样留着", "green", kept.label)

        val pendingClear = at(rating = null, label = null, clearLabel = true)
            .copy(sync = SyncState.UNSYNCED)
        val cleared = decideSwipe(pendingClear, SwipeAction.Reject).applyTo(pendingClear)
        assertTrue("那条'删色标'的命令必须原样留着, 由它的写入链路去消费", cleared.clearLabel)
    }

    // ── ①·2 **不知道电脑上是几星**时: 保留一个字节都不许写(本轮修的静默降级口子) ─────
    //
    // 这个口子的形状: `Decision.rating` 的 `null` 混了两种事实 —— "电脑上确实没有星级"与
    // "这台手机没读到"。老实现只看 `null`, 于是**读取失败**时右滑照样发 `rating: 3`, 把电脑上的
    // 4/5 星静默降级。下面每一条都同时给出**对照**, 否则"不写"可能只是因为"这一支本来就不写"。

    @Test
    fun keep_on_a_photo_whose_desktop_rating_is_unknown_writes_nothing() {
        val o = decideSwipe(blind(), SwipeAction.Keep)
        assertNull("不知道电脑上是几星时写 3 = 可能把桌面端的 4/5 星静默降级", o.rating)
        assertTrue("这一滑不产生写入", o.unchanged)
        assertTrue("而且它是**被拦住**的那一种'不写'(调用方连前进都不许)", o.blocked)
        assertEquals(KEEP_BLIND_MESSAGE, o.message)
        assertNotNull(o.message)
    }

    @Test
    fun a_known_unrated_photo_is_still_given_three_stars() {
        // 上面那条的**对照**, 也是规格 §8.2 的原文: 服务端**明确回报**没有星级 ⇒ 照写 3 星。
        // 少了这一条, "不写"就可能是因为"未知那一支把整个保留都废掉了"而通过。
        val o = decideSwipe(at(), SwipeAction.Keep)
        assertEquals(3, o.rating)
        assertFalse(o.unchanged)
        assertFalse("知道 ⇒ 不是被拦住", o.blocked)
    }

    @Test
    fun reject_still_writes_zero_when_the_desktop_rating_is_unknown() {
        // **决定性对照**: 左滑是用户**明确**说"我不要这张"(与桌面端 X 键同义), 与知道不知道
        // 无关 —— 把这一支也一起拦掉, "不知道"就退化成"整个筛片页都不能用"。
        val o = decideSwipe(blind(), SwipeAction.Reject)
        assertEquals(0, o.rating)
        assertFalse(o.unchanged)
        assertFalse(o.blocked)
    }

    @Test
    fun unknown_never_blocks_a_keep_that_had_nothing_to_write_anyway() {
        // 已有 ≥1 星时保留本来就不写任何东西 —— 与"知不知道"无关, 也就没有可降的级:
        // 这时**不许**把它降级成"被拦住"(那会让用户白白停在一张不用改的照片上)。
        val o = decideSwipe(blind(rating = 4), SwipeAction.Keep)
        assertNull(o.rating)
        assertFalse(o.blocked)
        assertTrue(o.unchanged)
        assertEquals("已保留 · 保持 4★", o.message)
    }

    @Test
    fun a_known_desktop_zero_is_upgraded_even_when_the_phone_never_touched_it() {
        // 电脑上明确是 0(废弃)⇒ 右滑抬回 3 星: 这是**知道**的世界里的老行为, 不许被新闸门误伤。
        val current = Decision(path = p, rating = null, desktopRating = DesktopRating.Rated(0))
        val o = decideSwipe(current, SwipeAction.Keep)
        assertEquals(3, o.rating)
        assertFalse(o.blocked)
    }

    @Test
    fun a_local_reject_with_an_unknown_desktop_is_also_blind_because_three_would_downgrade() {
        // 本地那份意图是 0(可能是一次**写失败**的废弃): 电脑上到底是不是 5 星没人知道。
        // 把它抬到 3 一样是"拿不知道去赌" —— 拦下来, 本地那份意图原样留着(用户还能重试它)。
        val o = decideSwipe(blind(rating = 0), SwipeAction.Keep)
        assertNull(o.rating)
        assertTrue(o.blocked)
        assertEquals(KEEP_BLIND_MESSAGE, o.message)
    }

    // ── ② 全矩阵不变量 ──────────────────────────────────────────────────────

    private data class Row(val rating: Int?, val label: String?, val action: SwipeAction)

    private val startRatings = listOf<Int?>(null, 0, 1, 2, 3, 4, 5)
    private val startLabels = listOf<String?>(null, "purple", "green", "red")

    /**
     * 7 × 4 × 2 = 56 行。起始色标那一维是**兼容维度**: 滑卡恒只写星级,
     * 起始带着旧色标(远端读回来的)时也不许被改动或随新意图重发。
     *
     * `null`(从没评过)与 `0`(明确废弃)都必须在里面 —— 本仓库的教训里有一条正是
     * "计数测试的夹具里没有未评分的照片, 于是它什么都没测到"。
     */
    private val matrix: List<Row> = startRatings.flatMap { r ->
        startLabels.flatMap { l ->
            SwipeAction.entries.map { a -> Row(r, l, a) }
        }
    }

    @Test
    fun the_matrix_is_big_enough_to_mean_something() {
        assertEquals("7 星级 × 4 起始色标 × 2 动作", 56, matrix.size)
        assertTrue("夹具里必须有未评分的照片", matrix.any { it.rating == null })
        assertTrue("夹具里必须有已评分的照片", matrix.count { (it.rating ?: 0) >= 1 } >= 20)
    }

    @Test
    fun every_row_of_the_matrix_obeys_the_rules() {
        for (row in matrix) {
            val current = at(rating = row.rating, label = row.label)
            val o = decideSwipe(current, row.action)
            val where = "rating=${row.rating} label=${row.label} action=${row.action}"
            val after = o.applyTo(current)

            // 滑卡恒只写星级: 要写时新意图不带色标(发出去的 label = null = 不动电脑上原有的),
            // 不写时本地意图一个字节都不变(旧色标也原样留着)。
            if (!o.unchanged) {
                assertNull("$where: 新意图恒不带色标", after.label)
                assertFalse("$where: 不许偷偷置上'删色标'", after.clearLabel)
            }

            val before = row.rating

            // 规矩二: **保留绝不降级**。已有 ≥1 星时不许写任何星级值; 写了就只能是把
            // "没评过/已废弃"抬到 3 星 —— 两种情况都不会让评分变小。
            if (row.action == SwipeAction.Keep) {
                if (before != null && before >= 1) {
                    assertNull("$where: 保留不许给已有 ≥1 星的照片写任何星级值", o.rating)
                }
                if (o.rating != null) {
                    assertEquals("$where: 保留要写就只写 3 星", KEEP_STARS, o.rating)
                    assertTrue("$where: 保留只可能把空/0 星抬起来", before == null || before < KEEP_STARS)
                }
                assertTrue(
                    "$where: 保留之后的有效星级不许比原来低",
                    (o.rating ?: before ?: 0) >= (before ?: 0),
                )
            }

            // 规矩一: 左滑(废弃) = 0 星, 除非它**已经**是 0 星(那就不写)
            if (row.action == SwipeAction.Reject) {
                if (before == REJECT_STARS) {
                    assertNull("$where: 已经是 0 星就不必再写一遍", o.rating)
                } else {
                    assertEquals("$where: 废弃必须写 0 星", REJECT_STARS, o.rating)
                }
                assertEquals("$where: 废弃之后有效星级就是 0", REJECT_STARS, o.rating ?: before)
            }

            // 星级取值只能是 0..5(与服务端 xmp:Rating 的闭集一致)
            if (o.rating != null) {
                assertTrue("$where: 星级越界 ${o.rating}", o.rating!! in 0..5)
            }

            // 规矩三: `unchanged` 与"落到意图上真的什么都没变"必须**互为充要** ——
            // 这一条同时挡住两种相反的错: 说了不写却改了, 说了要写却写了个空。
            assertEquals("$where: unchanged 必须严格等于'落到意图上没有任何变化'", o.unchanged, after == current)
            if (o.unchanged) {
                assertNotNull("$where: 不写就必须给一句话(规格 §8.2 的'仍要给出明确反馈')", o.message)
            }
            if (!o.unchanged) {
                assertNotNull("$where: 说要写就必须真的带了一个星级值出去", o.rating)
            }

            // 规矩 2′ 在这张矩阵里**一次都不该触发**: 这里的每一行都声明了"电脑上是什么"
            // (见 at())。它一旦在这里出现, 说明夹具把"知道"与"不知道"混了 —— 那正是
            // 让降级口子躲过测试的形状(单独一条矩阵专门测"不知道"那一支)。
            assertFalse("$where: 这张矩阵是'知道'的世界, 不该出现被拦住的保留", o.blocked)
        }
    }

    /**
     * "**不知道**电脑上是几星"那张矩阵(同样是 56 行, 每一行都用 [blind] 构造)。
     *
     * 它钉两件相反的事, 缺一条另一边都能蒙混过关:
     *   · **保留**在空/0 星时不许写、而且必须被拦住 —— 写 3 就是把电脑上可能存在的
     *     4/5 星静默降级; 已有 ≥1 星时本来就不写, 不许被拦;
     *   · **废弃**照旧写 0(明确的取舍) —— 它是"这条闸门只该拦保留"的对照:
     *     把闸门加宽到所有动作上, 这一半立刻红。
     */
    @Test
    fun no_row_of_the_matrix_writes_anything_when_the_desktop_rating_is_unknown() {
        var keeps = 0
        var rejects = 0
        for (row in matrix) {
            val current = blind(rating = row.rating, label = row.label)
            val o = decideSwipe(current, row.action)
            val where = "rating=${row.rating} label=${row.label} action=${row.action}"

            if (row.action == SwipeAction.Keep) {
                keeps++
                assertNull("$where: 不知道电脑上是几星 ⇒ 保留绝不许写星级(可能是 4/5 星)", o.rating)
                if (row.rating != null && row.rating >= 1) {
                    // 已有 ≥1 星: 保留本来就不写星级 —— 与知不知道无关, 没有可降的级,
                    // 所以**不许**被拦(那会让用户白白停在一张不用改的照片上)。
                    assertFalse("$where: 没有可降的级, 不该被拦", o.blocked)
                    assertTrue(
                        "$where: 要告诉用户保持了几星",
                        o.message!!.contains("保持 ${row.rating}★"),
                    )
                } else {
                    // 空/0 星 + 不知道 ⇒ **必须被拦住**, 而且一个字节都不写。
                    assertTrue("$where: 空/0 星 + 不知道 ⇒ 必须被拦住", o.blocked)
                    assertEquals(KEEP_BLIND_MESSAGE, o.message)
                    assertTrue("$where: 被拦住 = 什么都没写", o.unchanged)
                    assertEquals("$where: 本地意图一个字节都不许变", current, o.applyTo(current))
                }
            } else {
                rejects++
                if (row.rating == REJECT_STARS) {
                    assertNull("$where: 已经是 0 星", o.rating)
                } else {
                    assertEquals("$where: 废弃必须写 0 星", REJECT_STARS, o.rating)
                }
                assertFalse("$where: 废弃不该被'不知道'拦住", o.blocked)
            }
        }
        // 两支都要真的走到(与上一条矩阵同一条防假绿的理由)
        assertEquals(28, keeps)
        assertEquals(28, rejects)
    }

    @Test
    fun the_matrix_exercises_both_branches_by_a_known_count() {
        // 防"假绿"的第三条: 一个只跑得到一支的循环(或空矩阵)会让上面那条安静地通过。
        // 手算的算术写在注释里 —— 它与实现**不是**同一段代码。
        //  unchanged: 保留且星级 ∈1..5 → 5 种; 废弃且星级 ==0 → 1 种; 每种 4 个起始色标
        //             ⇒ (5 + 1) × 4 = 24
        val unchanged = matrix.count { row ->
            decideSwipe(at(row.rating, row.label), row.action).unchanged
        }
        assertEquals(24, unchanged)
        assertTrue(
            "unchanged 必须小于总行数(否则这条循环根本没走到'要写'那一支)",
            unchanged < matrix.size,
        )
    }

    // ── 方向 × 配置(手势语义是**可配置**的) ──────────────────────────────────

    @Test
    fun reversing_the_config_swaps_only_the_directions() {
        val reversed = SwipeConfig().reversed()
        assertEquals(SwipeAction.Keep, reversed.actionFor(SwipeDirection.Left))
        assertEquals(SwipeAction.Reject, reversed.actionFor(SwipeDirection.Right))
        // 同一个起始状态, 互换之后"右滑"的结论必须等于互换之前"左滑"的结论
        assertEquals(
            decideSwipe(at(rating = 5), SwipeAction.Reject),
            decideSwipe(at(rating = 5), SwipeDirection.Right, reversed),
        )
    }

    @Test
    fun the_direction_overload_goes_through_the_same_mapping() {
        val current = at(rating = null)
        assertEquals(
            decideSwipe(current, SwipeAction.Keep),
            decideSwipe(current, SwipeDirection.Right, SwipeConfig()),
        )
        assertEquals(
            decideSwipe(current, SwipeAction.Reject),
            decideSwipe(current, SwipeDirection.Left, SwipeConfig()),
        )
    }

    @Test(expected = IllegalArgumentException::class)
    fun a_config_that_maps_both_directions_to_the_same_action_is_rejected_loudly() {
        // 两侧同义 ⇒ 左滑右滑是同一件事, "取舍"就丢了。误配置必须当场炸, 不许安静退化。
        SwipeConfig(left = SwipeAction.Keep, right = SwipeAction.Keep)
    }

    @Test
    fun the_legend_and_names_say_what_each_direction_does() {
        // 配置可改就必须看得见 —— 这几句话直接画在滑卡页上。
        assertEquals("左滑 = 废弃(0★) · 右滑 = 保留(3★)", swipeLegend(SwipeConfig()))
        assertEquals("左滑 = 保留(3★) · 右滑 = 废弃(0★)", swipeLegend(SwipeConfig().reversed()))
        assertEquals("保留(3★)", actionWord(SwipeAction.Keep))
        assertEquals("废弃(0★)", actionWord(SwipeAction.Reject))
    }

    // ── 手势算术(阈值 = 屏宽 25%, 松手才决策) ────────────────────────────────

    @Test
    fun the_threshold_is_a_quarter_of_the_screen_width() {
        assertEquals(0.25f, SWIPE_THRESHOLD_FRACTION)
        assertEquals(250f, swipeThresholdPx(1000f))
        assertEquals(0f, swipeThresholdPx(0f))
        assertEquals("屏宽算不出来时给 0 = 这一下不判决策, 而不是无限敏感", 0f, swipeThresholdPx(-5f))
    }

    @Test
    fun the_release_conclusion_needs_the_full_threshold_and_is_symmetric() {
        val t = swipeThresholdPx(1000f)   // 250
        assertEquals(SwipeDirection.Left, swipeDirectionFor(-250f, t))
        assertEquals(SwipeDirection.Right, swipeDirectionFor(250f, t))
        assertNull("差一点点就回弹(不做决策)", swipeDirectionFor(-249.9f, t))
        assertNull(swipeDirectionFor(249.9f, t))
        assertNull("手指几乎没动", swipeDirectionFor(2f, t))
        assertNull("阈值非法时绝不决策", swipeDirectionFor(-9000f, 0f))
        assertNull(swipeDirectionFor(9000f, -1f))
    }
}
