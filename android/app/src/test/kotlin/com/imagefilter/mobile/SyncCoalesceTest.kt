// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile

import com.imagefilter.mobile.data.ApiClient
import com.imagefilter.mobile.data.buildHttpClient
import com.imagefilter.mobile.ui.Decision
import com.imagefilter.mobile.ui.DecisionStore
import com.imagefilter.mobile.ui.PENDING_MAX_ITEMS
import com.imagefilter.mobile.ui.PendingStore
import com.imagefilter.mobile.ui.PushResult
import com.imagefilter.mobile.ui.SYNC_QUEUE_MAX_ITEMS
import com.imagefilter.mobile.ui.SyncState
import com.imagefilter.mobile.ui.capPending
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.TimeUnit

/**
 * 后台合并同步 + 待重试硬顶 + 逐项隔离:
 *   ① 窗口内连续决定合成一个请求(连续滑卡不等网络的前提);
 *   ② 整批被 HTTP 拒绝时逐项隔离, 一张坏路径不毒整批;
 *   ③ 网络断开时不逐项重试(不把一次超时放大成 N 次);
 *   ④ 队列硬顶: 超顶不淘汰旧项、如实计数;
 *   ⑤ 入队即防抖落盘: 合并窗口内、以及一批同步**在飞期间**新入队的决定,
 *      不等批次落定就进待重试队列(进程被杀不丢的那条窄窗)。
 */
class SyncCoalesceTest {

    private lateinit var server: MockWebServer
    private lateinit var base: String
    private val token = "c".repeat(64)

    @Before
    fun setUp() {
        server = MockWebServer().also { it.start() }
        base = server.url("/").toString().trimEnd('/')
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
    }

    private fun store(
        pending: PendingStore? = null,
        coalesceWindowMs: Long = 80,
        persistDebounceMs: Long = 50,
        syncQueueMaxItems: Int = SYNC_QUEUE_MAX_ITEMS,
    ) = DecisionStore(
        ApiClient(base, token, buildHttpClient(token)),
        pending,
        syncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
        coalesceWindowMs = coalesceWindowMs,
        persistDebounceMs = persistDebounceMs,
        syncQueueMaxItems = syncQueueMaxItems,
    )

    /** 真实时间轮询等待(后台同步跑在 IO 作用域, 不是 runTest 的虚拟时钟)。 */
    private fun waitUntil(timeoutMs: Long, what: String, cond: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (cond()) return
            Thread.sleep(20)
        }
        assertTrue("等待超时: $what", cond())
    }

    private fun enqueueSummary(written: Int) {
        server.enqueue(
            MockResponse().setResponseCode(200).setBody(
                """{"written":$written,"skipped":0,"failed":0,"failures":[],"degraded":false}""",
            ),
        )
    }

    @Test
    fun rapid_decisions_coalesce_into_one_request() = runTest {
        enqueueSummary(5)
        val store = store()
        val paths = (1..5).map { "D:\\photos\\p$it.jpg" }
        for (p in paths) {
            store.applyLocal(Decision(p).withRating(3))
            val r = store.enqueueSync(listOf(p))
            assertTrue("本地先行: 立刻返回 Queued, 不等网络", r is PushResult.Queued)
        }
        store.flushSync()
        assertEquals("5 张连续决定只发 1 个请求", 1, server.requestCount)
        val body = server.takeRequest().body.readUtf8()
        for (p in paths) assertTrue("请求体包含 $p", body.contains("p${paths.indexOf(p) + 1}.jpg"))
        for (p in paths) assertEquals(SyncState.SYNCED, store.get(p).sync)
    }

    @Test
    fun same_path_keeps_only_latest_intent() = runTest {
        enqueueSummary(1)
        val store = store()
        val p = "D:\\photos\\a.jpg"
        store.applyLocal(Decision(p).withRating(3))
        store.enqueueSync(listOf(p))
        store.applyLocal(store.get(p).withRating(0))
        store.enqueueSync(listOf(p))
        store.flushSync()
        assertEquals(1, server.requestCount)
        val body = server.takeRequest().body.readUtf8()
        assertTrue("送的是最新意图 0 星: $body", body.contains("\"rating\":0"))
    }

    @Test
    fun http_rejected_batch_isolates_per_item() = runTest {
        // 整批 403(一张路径越界), 逐项重发后好照片落定、坏的单独失败。
        server.enqueue(
            MockResponse().setResponseCode(403).setBody("""{"code":"forbidden"}"""),
        )
        enqueueSummary(1) // a.jpg 成
        server.enqueue(
            MockResponse().setResponseCode(403).setBody("""{"code":"forbidden"}"""),
        ) // b.jpg 坏
        val store = store()
        val a = "D:\\photos\\a.jpg"
        val b = "D:\\photos\\b.jpg"
        store.applyLocal(Decision(a).withRating(3))
        store.applyLocal(Decision(b).withRating(3))
        val result = store.push(listOf(a, b))
        assertTrue(result is PushResult.Failed)
        assertEquals("整批 1 + 逐项 2 = 3 个请求", 3, server.requestCount)
        assertEquals("好照片不被坏路径毒掉", SyncState.SYNCED, store.get(a).sync)
        assertEquals(SyncState.UNSYNCED, store.get(b).sync)
    }

    @Test
    fun network_failure_does_not_retry_per_item() = runTest {
        server.shutdown()
        val store = store()
        val paths = (1..3).map { "D:\\photos\\p$it.jpg" }
        for (p in paths) store.applyLocal(Decision(p).withRating(3))
        val result = store.push(paths)
        assertTrue(result is PushResult.Failed)
        // 一个请求都没被确认, 但也只尝试了整批那一次(请求数无法在关掉的
        // server 上数, 用结论形态断言: 整批失败、逐项都带码)。
        val failed = result as PushResult.Failed
        assertEquals(3, failed.failures.size)
        for (p in paths) assertEquals(SyncState.UNSYNCED, store.get(p).sync)
    }

    @Test
    fun pending_cap_keeps_earliest_and_counts_rejected() {
        val items = (1..PENDING_MAX_ITEMS + 5).associate { i ->
            val p = "D:\\photos\\p$i.jpg"
            p to Decision(p).withRating(3)
        }
        val (kept, rejected) = capPending(items)
        assertEquals(PENDING_MAX_ITEMS, kept.size)
        assertEquals(5, rejected)
        assertTrue("最早的决定不被淘汰", kept.containsKey("D:\\photos\\p1.jpg"))
    }

    @Test
    fun pending_store_reports_overflow() = runTest {
        val pending = PendingStore(FakePendingQueue())
        val local = (1..PENDING_MAX_ITEMS + 3).map { i ->
            Decision("D:\\photos\\p$i.jpg").withRating(3)
                .copy(sync = SyncState.UNSYNCED)
        }
        val snap = pending.reconcile(local)
        assertTrue("超顶必须说出来", snap.overflow)
        assertEquals(3, snap.overflowRejected)
        assertEquals(PENDING_MAX_ITEMS, snap.count)
        assertTrue(pending.overflow)
    }

    @Test
    fun enqueue_persists_before_coalesce_window_ends() = runTest {
        // 合并窗口拉长到 800ms: 第一张靠 drain 启动落盘, 第二张在窗口内入队时
        // drain 的落盘早已跑完、请求还没发 —— 它能进待重试队列, 只可能是
        // 入队触发的防抖落盘。这正是"决定一做出就进待重试队列"的可断言形态。
        enqueueSummary(2)
        val fake = FakePendingQueue()
        val pending = PendingStore(fake)
        val store = store(pending, coalesceWindowMs = 800, persistDebounceMs = 50)
        val a = "D:\\photos\\a.jpg"
        val b = "D:\\photos\\b.jpg"
        store.applyLocal(Decision(a).withRating(3))
        store.enqueueSync(listOf(a))
        waitUntil(2_000, "第一张落盘") { runBlocking { pending.all() }.containsKey(a) }
        store.applyLocal(Decision(b).withRating(0))
        store.enqueueSync(listOf(b))
        waitUntil(500, "窗口内入队的第二张在请求发出前落盘") {
            runBlocking { pending.all() }.containsKey(b)
        }
        assertEquals("落盘发生在合并窗口结束/请求发出之前", 0, server.requestCount)
        store.flushSync()
        assertEquals(SyncState.SYNCED, store.get(a).sync)
        assertEquals(SyncState.SYNCED, store.get(b).sync)
        assertTrue("确认后出待重试队列", pending.all().isEmpty())
    }

    @Test
    fun decisions_made_while_batch_in_flight_persist_before_it_settles() = runTest {
        // 回归钉子: 一批同步在飞(响应体延迟 2.5s, 模拟慢电脑/15s 读超时那一段)
        // 期间新滑的决定, 必须在批次落定**之前**就进待重试队列 —— 旧实现里
        // 它们只活在内存, 进程被杀即丢。
        server.enqueue(
            MockResponse().setResponseCode(200)
                .setBody("""{"written":1,"skipped":0,"failed":0,"failures":[],"degraded":false}""")
                .setBodyDelay(2_500, TimeUnit.MILLISECONDS),
        )
        enqueueSummary(3) // 在飞期间入队的那三张, 下一批送
        val fake = FakePendingQueue()
        val pending = PendingStore(fake)
        val store = store(pending, coalesceWindowMs = 10, persistDebounceMs = 50)
        val a = "D:\\photos\\a.jpg"
        store.applyLocal(Decision(a).withRating(3))
        store.enqueueSync(listOf(a))
        // 等请求真的发出去(响应还在路上 = 在飞)
        val first = server.takeRequest(2, TimeUnit.SECONDS)
        assertTrue("第一批请求已发出", first != null)
        val savesBefore = fake.saves.size
        val fresh = listOf("b", "c", "d").map { "D:\\photos\\$it.jpg" }
        val t0 = System.currentTimeMillis()
        for (p in fresh) {
            store.applyLocal(Decision(p).withRating(0))
            store.enqueueSync(listOf(p))
        }
        waitUntil(1_500, "在飞期间的新决定落盘") {
            val all = runBlocking { pending.all() }
            fresh.all { all.containsKey(it) }
        }
        val elapsed = System.currentTimeMillis() - t0
        assertTrue("秒级内落盘(实际 ${elapsed}ms), 不等 2.5s 的在飞批次", elapsed < 1_500)
        assertEquals("落盘时第一批仍在飞(第二个请求还没发)", 1, server.requestCount)
        assertTrue(
            "防抖合并: 连续三张只写一两次盘(实际 ${fake.saves.size - savesBefore} 次)",
            fake.saves.size - savesBefore <= 2,
        )
        assertTrue("持久队列 overflow 状态流可观察", pending.overflowRejectedState.value == 0)
        store.flushSync()
        for (p in listOf(a) + fresh) assertEquals(SyncState.SYNCED, store.get(p).sync)
        assertTrue(pending.all().isEmpty())
    }

    @Test
    fun sync_queue_hard_cap_keeps_earliest_and_counts_rejected() = runTest {
        // 硬顶与持久队列对齐(2000); 用注入的小顶真的撞一次:
        // 先来先留、超顶计数、被拒的决定仍落盘进待重试(不静默丢)。
        assertEquals(PENDING_MAX_ITEMS, SYNC_QUEUE_MAX_ITEMS)
        assertEquals(2000, SYNC_QUEUE_MAX_ITEMS)
        enqueueSummary(3)
        val fake = FakePendingQueue()
        val pending = PendingStore(fake)
        val store = store(
            pending,
            coalesceWindowMs = 300,
            persistDebounceMs = 50,
            syncQueueMaxItems = 3,
        )
        val paths = (1..5).map { "D:\\photos\\p$it.jpg" }
        for (p in paths) {
            store.applyLocal(Decision(p).withRating(3))
            store.enqueueSync(listOf(p))
        }
        assertEquals("内存队列钳在硬顶", 3, store.queuedSyncCount())
        assertEquals("超顶如实计数(界面靠它亮警告)", 2, store.syncQueueOverflowRejected.value)
        store.flushSync()
        assertEquals(1, server.requestCount)
        val body = server.takeRequest().body.readUtf8()
        for (p in paths.take(3)) {
            assertEquals("最早的决定不被淘汰且已同步: $p", SyncState.SYNCED, store.get(p).sync)
        }
        assertTrue("请求只带硬顶内的三张", body.contains("p3.jpg") && !body.contains("p4.jpg"))
        for (p in paths.drop(3)) {
            assertEquals("被拒的没被自动同步: $p", SyncState.UNSYNCED, store.get(p).sync)
            assertTrue("被拒的仍在待重试队列里可重试: $p", pending.all().containsKey(p))
        }
        assertFalse("队列排空后超顶计数清零", store.syncQueueOverflowRejected.value > 0)
    }

    @Test
    fun sync_latency_loopback_is_fast() = runTest {
        // 本地回环量化: 合并窗口 80ms + 一次往返, 结论应在预算内落定。
        // (真机局域网 P50≤300ms/P95≤1s 需真机验证, 这里只钉回环量级。)
        repeat(5) { enqueueSummary(1) }
        val store = store()
        val samples = mutableListOf<Long>()
        for (i in 1..5) {
            val p = "D:\\photos\\lat$i.jpg"
            store.applyLocal(Decision(p).withRating(3))
            val t0 = System.nanoTime()
            store.enqueueSync(listOf(p))
            store.flushSync()
            samples += (System.nanoTime() - t0) / 1_000_000
        }
        samples.sort()
        println("sync loopback ms: $samples")
        assertTrue("回环同步中位 ${samples[2]}ms 应 < 300ms", samples[2] < 300)
    }
}
