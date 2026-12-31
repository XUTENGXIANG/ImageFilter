// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import com.imagefilter.mobile.ui.theme.ImageFilterTheme
import com.imagefilter.mobile.ui.theme.LocalPhotoPalette
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade
import com.imagefilter.mobile.data.Pairing
import com.imagefilter.mobile.data.WriteAction
import com.imagefilter.mobile.ui.components.AppErrorCard
import com.imagefilter.mobile.ui.components.AppFilterChip
import com.imagefilter.mobile.ui.components.AppHint
import com.imagefilter.mobile.ui.components.AppIconButton
import com.imagefilter.mobile.ui.components.AppIcons
import com.imagefilter.mobile.ui.components.AppInlineTopBar
import com.imagefilter.mobile.ui.components.AppTextButton
import com.imagefilter.mobile.ui.components.rememberAppHaptics
import com.imagefilter.mobile.ui.theme.AppMotion
import com.imagefilter.mobile.ui.theme.AppRadius
import com.imagefilter.mobile.ui.theme.AppSpacing
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.math.hypot

/**
 * **滑卡筛片**(M3′ 的主动作) —— 一次手势做完一张的取舍。
 *
 * 逻辑**一行都不在这里**: 手势 → 方向 → [decideSwipe] → 写入, 全在 [ViewerViewModel.swipe] 与
 * `Swipe.kt` 的纯函数里; 状态、预取、失败卡复用 M2′ 的查看器那一套。所以这个文件只做三件事:
 * 收状态、把手势翻译成"方向 + 松手", 把卡片与反馈画出来。
 *
 * 复用的四条(计划 Task 1 的硬要求):
 *   · **同一个 [DecisionStore]**(由网格持有、传进来): 筛选、角标、滑卡必须是**同一份**真相;
 *   · **同一个预取器**([ViewerViewModel.prefetchUrls], 只把前向窗口开到 2 张 —— 规格 §8.2
 *     "当前张 + 后 2 张") —— **绝不**另写一套, 而且预取**永远是默认档**(高清可能触发电脑全解码,
 *     预取它等于每滑一张卡一次);
 *   · **同一个自动前进开关**([swipeViewModel] 里的 `advanceOnWriteSuccess = true`) ——
 *     写成功才前进, **失败绝不前进**(那会让用户以为打过了);
 *   · **同一张失败卡**([WriteFailureCard])与同一句"未同步 N 张"(纪律③)。
 *
 * 手势规则(规格 §8.2 写死, 判据与查看器同一处 [isViewingMode]):
 *   · 默认态: **单指水平拖动** = 滑卡, 卡片跟手; 拖过**屏宽 25%**松手才决策, 没过**回弹**;
 *   · **双指捏合** → 以双指中心为锚缩放(橡皮筋过冲, 松手弹簧落定), 进入查看态后
 *     单指 = 平移, **滑卡禁用**; 双指落下立即取消滑卡判定;
 *   · **双击** → 以点击点为锚放大 2x / 还原 1x(弹簧过渡);
 *   · 缩回原始比例(1x, 或松手低于 1.05x)→ 恢复滑卡;
 *   · 长按**不做**特别的事: 色标面板**一直**在底部([RatingBar]), 少一个会跟滑卡抢手势的检测器。
 *
 * ⚠️ **本文件的手势部分没有真机验证**(本轮没有设备, 也不为本任务引入 Compose UI 测试依赖):
 * `awaitEachGesture` 那一段是标准用法, 但"单指不抖成捏合、双指不误触发滑卡、回弹跟手"只能
 * 在真机上确认, 见报告里的 UNVERIFIED 清单。**语义**那一段(这一滑到底写什么)有 100+ 条
 * JVM 用例钉着。
 *
 * M3′ Task 2 在这一页右上角加了**撤销**(多步, 内存栈上限 [UNDO_LIMIT], 见 [UndoStack]):
 * 滑卡是高速连续操作, 误操作的代价比点星级大得多 —— 撤销的语义(恢复哪一份意图、要不要写回
 * 电脑)全在 [ViewerViewModel.undo] 与 [DecisionStore.undo] 里, 这里只有按钮与"还剩几步"。
 */
@Composable
fun SwipeScreen(
    pairing: Pairing,
    /** 要滑的那些照片 —— **筛出来的**那一批(顺序逐字保留)。 */
    items: List<GridItem>,
    startIndex: Int = 0,
    /** 星级/色标的本地镜像。**由网格建、由网格持有**(它必须活得比这一页久)。 */
    decisions: DecisionStore,
    /**
     * **持久待重试队列**(M3′ Task 3)—— 由网格建、与 [decisions] 用的是**同一个实例**。
     *
     * 这一页**自己**用它数角标: 关着电脑滑三张, 角标必须当场从 0 变成 3(`LaunchedEffect` 挂在
     * "这一次写入落定了没有"上)。等回到网格才更新的话, 用户在这一页就看不到"刚才那些没写进去",
     * 而那正是本任务要消灭的那种"打完分才发现白打"。
     */
    pending: PendingStore,
    /** 打开待重试面板(面板本身由网格画在最上层 —— 它只有一个, 不许各页各画一个)。 */
    onOpenPending: () -> Unit,
    onClose: () -> Unit,
    /**
     * 「回网格刷新」这个动作 —— 由网格提供(它有 `GridViewModel`)。这一页自己刷新不了目录。
     */
    onReloadFolder: () -> Unit,
) {
    val context = LocalContext.current
    // 与网格、与 ApiClient 共用同一枚 token 的**同一个** OkHttpClient(见 rememberAppImageLoader)
    val imageLoader = rememberAppImageLoader(pairing.token)
    val density = LocalDensity.current
    // 阈值 = 屏宽 25%(规格 §8.2); 换算只在这一处做一次(纯状态里拿不到屏幕宽度)
    val thresholdPx = with(density) {
        swipeThresholdPx(LocalConfiguration.current.screenWidthDp.dp.toPx())
    }
    val scope = rememberCoroutineScope()
    val haptics = rememberAppHaptics()
    // 邻图预取闸门: 新一批预取取消上一批未完成的, 当前图永远优先(见 PrefetchGate)。
    val prefetchGate = remember { PrefetchGate() }
    DisposableEffect(prefetchGate) { onDispose { prefetchGate.cancelAll() } }
    val screenWidthPx = with(density) {
        LocalConfiguration.current.screenWidthDp.dp.toPx()
    }

    /** 手势语义(左 = 废弃 / 右 = 保留 / 只写星级是**默认**; 用户可在这一页改)。 */
    var config by remember { mutableStateOf(DEFAULT_SWIPE_CONFIG) }

    // key 里有 items: 换了这一批(网格里换了筛选条件)必须换一份状态, 不许把上一批留在屏幕上。
    val vm = remember(pairing, items, startIndex, decisions, thresholdPx) {
        // 参数**只在这一处定**(见 Swipe.kt 的 swipeViewModel): 自动前进 + 后 2 张默认档预取。
        // 那份配置本身有 JVM 单测盯着, 所以它不是"只有真机才知道对不对"的一段。
        swipeViewModel(
            pairing = pairing,
            items = items,
            startIndex = startIndex,
            thresholdPx = thresholdPx,
            decisions = decisions,
            // 预取走 Coil 的 enqueue(没有 target 的请求 = 只把图备进缓存)。
            // URL 由状态机给, **一律是默认档**。
            prefetch = { urls ->
                // 可取消的邻图预取: 滑过去之后旧邻图立刻让位给当前图。
                prefetchGate.replace(
                    imageLoader,
                    prefetchRequests(context, urls, screenWidthPx.toInt()),
                )
            },
        )
    }
    val state by vm.state.collectAsState()

    /**
     * 手指带动的偏移(水平决策 + 垂直跟随)。
     *
     * 拖动逐事件直接写值(`floatValue`), 每一帧只在 `graphicsLayer` 里读,
     * 不触发整页重组 —— 这是 60fps 的前提。松手后:
     *   · 决策 → 卡片**带松手速度飞出**(独立的飞出层, 下一张同时登场),
     *     本地立刻落定前进, 同步在后台合并送, 不等网络;
     *   · 不决策/被拦住 → 弹簧回弹并**继承松手速度**, 中途可被新手指抓住。
     */
    val currentPath = state.current?.path
    val dragX = remember(currentPath) { mutableFloatStateOf(0f) }
    val dragY = remember(currentPath) { mutableFloatStateOf(0f) }
    val settleJob = remember { mutableStateOf<Job?>(null) }
    /**
     * 缩放的**显示层**变换: 真相在 vm.state.mode(isViewing 判据), 这里是
     * 弹簧动画的载体 —— 双击/松手落定时 mode 先写目标值(手势含义立刻切换),
     * 显示层用与滑卡同一套弹簧(dragSettle)追过去; 捏合时逐事件直写并同步 mode。
     * 中途被新手指抓住: 取消弹簧, 以显示层当前值为基准继续(可打断、速度连续)。
     */
    val zoomScaleAnim = remember { Animatable(1f) }
    val zoomXAnim = remember { Animatable(0f) }
    val zoomYAnim = remember { Animatable(0f) }
    val zoomJob = remember { mutableStateOf<Job?>(null) }
    // 捏合直写显示层的待写队列(只留最新一帧): awaitEachGesture 是受限挂起
    // 作用域, 不能在里面直接调 suspend 的 Animatable.snapTo, 所以手势里只
    // 把目标塞进这里, 由一个协程顺序消费 —— 顺序不乱、旧帧自动被新帧覆盖。
    val snapPending = remember { mutableStateOf<ViewerMode?>(null) }
    val snapJob = remember { mutableStateOf<Job?>(null) }
    /** 手势区尺寸(px): 缩放锚点/钳边数学的参照系。 */
    val cardBoxSize = remember { mutableStateOf(IntSize.Zero) }
    /** 上一次轻点(双击判定): 时间 + 位置, 跨手势保留。 */
    val lastTap = remember { mutableStateOf<Triple<Long, Float, Float>?>(null) }
    // 换一张: 显示层对齐 mode(go() 已把 mode 归位 1x), 不把上一张的放大带过来。
    LaunchedEffect(currentPath) {
        snapPending.value = null
        snapJob.value?.cancel()
        zoomJob.value?.cancel()
        val m = vm.state.value.mode
        zoomScaleAnim.snapTo(m.scale)
        zoomXAnim.snapTo(m.offsetX)
        zoomYAnim.snapTo(m.offsetY)
        lastTap.value = null
    }
    /** 正在飞出的卡片(可多张: 连续快滑时前一张还没飞完, 下一张已经能拖了)。 */
    var flyingCards by remember { mutableStateOf<List<FlyingCard>>(emptyList()) }
    /** 上一张飞出时后卡的登场进度: 新卡从那个缩放接续, 不跳变。 */
    var enterFromScale by remember { mutableFloatStateOf(0.94f) }
    DisposableEffect(currentPath) {
        onDispose { settleJob.value?.cancel() }
    }

    /**
     * 待重试的项数(角标画的数)。
     *
     * 它的来源是**队列本身**([PendingStore.snapshot]), 不是"这一页看起来改了几张" ——
     * 重启之后本地镜像是空的, 而队列里还躺着昨晚那三张。
     *
     * 刷新时机挂在 [ViewerState.writing] 上: 那正是"这一次写入落定了没有"的那条边沿
     * (true → false), 所以关着电脑滑一张, 角标当场 +1, 不必等退出这一页。
     */
    var pendingCount by remember { mutableStateOf(0) }
    LaunchedEffect(state.writing, state.unsyncedCount) {
        pendingCount = pending.snapshot().count
    }
    // 超顶警告直接收集计数状态流(持久队列 + 内存同步队列任一撞顶都亮):
    // 入队防抖落盘是异步的, 靠上面那个快照边沿刷新会在"滑到超顶后停手"时
    // 迟迟不出现; 状态流在落盘撞顶那一刻就推到界面。
    val pendingOverflowRejected by pending.overflowRejectedState.collectAsState()
    val syncOverflowRejected by decisions.syncQueueOverflowRejected.collectAsState()
    val pendingOverflow = pendingOverflowRejected > 0 || syncOverflowRejected > 0

    // 系统返回键 = 关掉滑卡页(它比网格那个 BackHandler 后注册, 所以先吃到返回键)
    BackHandler { onClose() }

    // 进来就把下一张(默认档)拉起来, 免得第一滑之后要等图
    LaunchedEffect(vm) { vm.open() }

    // 滑卡页与查看器同样**始终深色**: 黑画布上的照片才是主角, 浅色主题不改这一页。
    ImageFilterTheme(darkTheme = true) {
        val p = LocalPhotoPalette.current

        Surface(modifier = Modifier.fillMaxSize(), color = Color.Black) {
            Column(modifier = Modifier.fillMaxSize()) {
                SwipeTopBar(
                    title = state.title,
                    unsyncedLabel = state.unsyncedLabel,
                    // 顶栏那**一个**角标: 待重试队列优先(按下去打开重试面板), 队列为空的窗口里退回
                    // "未同步 N 张·重试"(按下去把这一批未同步的推一遍)。显示什么与按下去做什么
                    // 由 [topBarBadge] 一处决定, 两句话数的是同一个集合。
                    pendingCount = pendingCount,
                    onOpenPending = onOpenPending,
                    undoCount = state.undoCount,
                    // 撤销 = 把上一步决策恢复回去(多步, 内存栈上限 UNDO_LIMIT, 见 UndoStack)。
                    // ⚠️ 写入在飞时它会被禁用([SwipeTopBar] 里判 writing): 撤销与写入并发会让
                    // "电脑上到底是哪一版"变成一句话说不清的事。
                    onUndo = { scope.launch { vm.undo() } },
                    writing = state.writing,
                    onRetryUnsynced = { scope.launch { vm.retryAllUnsynced() } },
                    onClose = onClose,
                )

                SwipeConfigRow(config = config, onConfig = { config = it })

                // ── 卡片栈(手势区) ──────────────────────────────────────────────
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .padding(horizontal = 12.dp)
                        // 单指水平拖动 = 滑卡; 双指捏合 = 进查看态(此后单指平移, 滑卡禁用)。
                        // **一个**检测器管完整场手势(从按下到松手): "松手才决策"是规格要求,
                        // 而两个检测器叠在一起必然互相抢事件(那正是 §8.2 点名要避免的事)。
                        // key 用 `vm`: 它换了(换了这一批)才重建手势; `dragX` 每帧都在变,
                        // 绝不能把它放进 key —— 那会在拖动中途把这一场手势掐掉。
                        .clipToBounds()
                        .onSizeChanged { cardBoxSize.value = it }
                        .pointerInput(vm, dragX, dragY) {
                            // 显示层 → mode 的同步写: 捏合/平移逐事件直写(跟手),
                            // 双击/落定先写目标(mode 立刻决定手势含义), 显示层弹簧追。
                            fun writeMode(m: ViewerMode) {
                                vm.setViewMode(m)
                            }
                            // 捏合逐事件直写显示层: awaitEachGesture 是受限挂起
                            // 作用域, 不能在里面调 suspend 的 snapTo, 所以只把
                            // 最新目标塞进 snapPending, 单协程顺序消费(旧帧被
                            // 新帧覆盖, 不乱序、不堆积)。
                            fun snapDisplay(m: ViewerMode) {
                                snapPending.value = m
                                if (snapJob.value?.isActive == true) return
                                snapJob.value = scope.launch {
                                    while (true) {
                                        val target = snapPending.value ?: break
                                        snapPending.value = null
                                        zoomScaleAnim.snapTo(target.scale)
                                        zoomXAnim.snapTo(target.offsetX)
                                        zoomYAnim.snapTo(target.offsetY)
                                    }
                                }
                            }
                            fun springDisplayTo(m: ViewerMode) {
                                snapPending.value = null
                                snapJob.value?.cancel()
                                zoomJob.value?.cancel()
                                zoomJob.value = scope.launch {
                                    launch {
                                        zoomXAnim.animateTo(m.offsetX, AppMotion.dragSettle)
                                    }
                                    launch {
                                        zoomYAnim.animateTo(m.offsetY, AppMotion.dragSettle)
                                    }
                                    zoomScaleAnim.animateTo(m.scale, AppMotion.dragSettle)
                                }
                            }
                            fun displayMode() = ViewerMode(
                                zoomScaleAnim.value, zoomXAnim.value, zoomYAnim.value,
                            )
                            awaitEachGesture {
                                val down = awaitFirstDown(requireUnconsumed = true)
                                // 抓住正在回弹的卡片: 停在当前位置, 从这里继续跟手(可打断)。
                                settleJob.value?.cancel()
                                var dragged = dragX.floatValue
                                var draggedY = dragY.floatValue
                                var pinched = false
                                var released = false
                                var crossedThreshold = abs(dragged) >= thresholdPx
                                val tracker = PointerVelocityTracker()
                                tracker.add(down.uptimeMillis, down.position.x, down.position.y)
                                var lastUptime = down.uptimeMillis
                                // 轻点追踪(双击判定): 起点/最大位移/是否多指。
                                val downTime = down.uptimeMillis
                                var maxMovePx = 0f
                                var multiTouch = false
                                var prevCentroidX: Float? = null
                                var prevCentroidY: Float? = null
                                val boxW = cardBoxSize.value.width.toFloat()
                                val boxH = cardBoxSize.value.height.toFloat()
                                while (!released) {
                                    val event = awaitPointerEvent()
                                    val zoom = event.calculateZoom()
                                    val pan = event.calculatePan()
                                    val pressedCount = event.changes.count { it.pressed }
                                    val change = event.changes.firstOrNull()
                                    if (change != null) {
                                        lastUptime = change.uptimeMillis
                                        tracker.add(
                                            change.uptimeMillis,
                                            change.position.x,
                                            change.position.y,
                                        )
                                        val mv = hypot(
                                            change.position.x - down.position.x,
                                            change.position.y - down.position.y,
                                        )
                                        if (mv > maxMovePx) maxMovePx = mv
                                    }
                                    when {
                                        // ① 双指落下/捏合: 立即取消滑卡判定并接管缩放。
                                        //    以双指中心为锚(centroid 相对手势区中心),
                                        //    双指平行移动(zoom=1)也走这里 = 放大态平移。
                                        pressedCount >= 2 -> {
                                            if (!pinched) {
                                                pinched = true
                                                multiTouch = true
                                                // 滑卡位移弹簧归位, 不瞬跳; 速度采样作废,
                                                // 松手不许把捏合前的甩速算成决策。
                                                tracker.reset()
                                                if (dragged != 0f || draggedY != 0f) {
                                                    val fromX = dragged
                                                    val fromY = draggedY
                                                    settleJob.value?.cancel()
                                                    settleJob.value = scope.launch {
                                                        val ax = Animatable(fromX)
                                                        val ay = Animatable(fromY)
                                                        launch {
                                                            ay.animateTo(0f, AppMotion.dragSettle) {
                                                                dragY.floatValue = value
                                                            }
                                                        }
                                                        ax.animateTo(0f, AppMotion.dragSettle) {
                                                            dragX.floatValue = value
                                                        }
                                                    }
                                                    dragged = 0f
                                                    draggedY = 0f
                                                }
                                                // 抓住正在弹簧的缩放: 以显示层当前值为基准。
                                                zoomJob.value?.cancel()
                                                writeMode(displayMode())
                                            }
                                            val centroid = event.calculateCentroid()
                                            val cx = centroid.x - boxW / 2f
                                            val cy = centroid.y - boxH / 2f
                                            var m = anchoredZoom(
                                                displayMode(), zoom, cx, cy, boxW, boxH,
                                            )
                                            val pcx = prevCentroidX
                                            val pcy = prevCentroidY
                                            if (pcx != null && pcy != null) {
                                                m = panZoom(m, cx - pcx, cy - pcy, boxW, boxH)
                                            }
                                            prevCentroidX = cx
                                            prevCentroidY = cy
                                            writeMode(m)
                                            snapDisplay(m)
                                        }
                                        // ② 查看态(含刚捏合完剩一指): 单指**平移**, 绝不滑卡。
                                        pinched || vm.state.value.isViewing -> {
                                            prevCentroidX = null
                                            prevCentroidY = null
                                            val m = panZoom(
                                                displayMode(), pan.x, pan.y, boxW, boxH,
                                            )
                                            writeMode(m)
                                            snapDisplay(m)
                                        }
                                        // ③ 决策态: 卡片 1:1 跟手(直接写值, 不挂起、不重组)
                                        else -> {
                                            dragged += pan.x
                                            draggedY += pan.y * SWIPE_VERTICAL_FOLLOW
                                            dragX.floatValue = dragged
                                            dragY.floatValue = draggedY
                                            // 越过决策线给一次触觉, 退回来再越过再给 ——
                                            // 手指需要知道"这一滑现在算不算数"。
                                            val over = abs(dragged) >= thresholdPx
                                            if (over && !crossedThreshold) haptics.threshold()
                                            crossedThreshold = over
                                        }
                                    }
                                    if (event.changes.none { it.pressed }) {
                                        released = true
                                    } else {
                                        event.changes.forEach { it.consume() }
                                    }
                                }
                                // ── 轻点/双击: 短时、小位移、单指才算点按。
                                //    单击本身不做事(不与星级/色标抢), 只记账等第二下;
                                //    双击以点击点为锚放大/还原, mode 先写目标、显示层弹簧追。
                                val tapSlopPx = with(density) { 24.dp.toPx() }
                                val isTap = !multiTouch && !pinched &&
                                    lastUptime - downTime <= 250L && maxMovePx <= tapSlopPx
                                if (isTap) {
                                    val prev = lastTap.value
                                    if (prev != null && isDoubleTap(
                                            prev.first, prev.second, prev.third,
                                            lastUptime, down.position.x, down.position.y,
                                        )
                                    ) {
                                        lastTap.value = null
                                        zoomJob.value?.cancel()
                                        val target = doubleTapZoomTarget(
                                            displayMode(),
                                            down.position.x - boxW / 2f,
                                            down.position.y - boxH / 2f,
                                            boxW, boxH,
                                        )
                                        writeMode(target)
                                        springDisplayTo(target)
                                        return@awaitEachGesture
                                    }
                                    lastTap.value = Triple(
                                        lastUptime, down.position.x, down.position.y,
                                    )
                                } else {
                                    lastTap.value = null
                                }
                                // ── 松手: 动量投影判定(位移 + 速度), 不是只看位移 ──
                                val velocityX = tracker.velocityX(lastUptime)
                                val velocityY = tracker.velocityY(lastUptime)
                                if (pinched || vm.state.value.isViewing) {
                                    // 缩放落定: 橡皮筋过冲弹簧拉回; 低于 1.05x 回 1x
                                    // 恢复滑卡, 否则停留在放大态可继续平移看细节。
                                    val target = zoomSettleTarget(displayMode(), boxW, boxH)
                                    writeMode(target)
                                    springDisplayTo(target)
                                    return@awaitEachGesture
                                }
                                val release = decideSwipeRelease(dragged, velocityX, thresholdPx)
                                val direction = release.direction
                                // 被拦住(不知道电脑上是几星的保留)不许飞出: 飞出去
                                // 等于假装记下了。先预演结论再决定飞还是弹。
                                val outcome = direction?.let { vm.previewSwipe(it, config) }
                                if (direction != null && outcome?.blocked != true) {
                                    // 飞出: 捕获这一张的画面进飞出层, 本地立刻落定前进,
                                    // 同步后台合并送。下一张当场可拖, 不等飞出播完。
                                    val flyingPhoto = vm.state.value.current
                                    val flyingUrl = vm.state.value.displayUrl
                                    enterFromScale = swipeBackCardScale(
                                        swipeBackCardProgress(dragged, thresholdPx),
                                    )
                                    if (flyingPhoto != null) {
                                        flyingCards = (flyingCards + FlyingCard(
                                            id = flyingPhoto.path + "@" + lastUptime,
                                            photo = flyingPhoto,
                                            url = flyingUrl,
                                            startX = dragged,
                                            startY = draggedY,
                                            velocityX = velocityX,
                                            velocityY = velocityY * SWIPE_VERTICAL_FOLLOW,
                                            direction = direction,
                                        )).takeLast(3)
                                    }
                                    dragX.floatValue = 0f
                                    dragY.floatValue = 0f
                                    // backgroundSync 路径不挂起(本地落定+排队), 直接调用
                                    // 保证状态前进与飞出层同帧发生, 不闪重复卡。
                                    vm.swipeLocal(direction, config)
                                } else {
                                    if (direction != null) {
                                        // 被拦住: 把那句话说出来(不前进、不写入)。
                                        vm.swipeLocal(direction, config)
                                    }
                                    // 回弹继承松手速度: 往回甩就带速弹回, 慢放就轻轻落位。
                                    settleJob.value?.cancel()
                                    settleJob.value = scope.launch {
                                        val animX = Animatable(dragX.floatValue)
                                        val animY = Animatable(dragY.floatValue)
                                        launch {
                                            animY.animateTo(
                                                targetValue = 0f,
                                                animationSpec = AppMotion.dragSettle,
                                                initialVelocity = velocityY * SWIPE_VERTICAL_FOLLOW,
                                            ) { dragY.floatValue = value }
                                        }
                                        animX.animateTo(
                                            targetValue = 0f,
                                            animationSpec = AppMotion.dragSettle,
                                            initialVelocity = velocityX,
                                        ) { dragX.floatValue = value }
                                    }
                                }
                            }
                        },
                ) {
                    val next = state.photos.getOrNull(state.index + 1)
                    if (next != null) {
                        // 后面那张: 随当前卡拖动连续长大/变实(它已被预取, 滑过去是瞬时的)
                        SwipeCardBack(
                            photo = next,
                            url = vm.defaultUrlAt(state.index + 1).orEmpty(),
                            imageLoader = imageLoader,
                            dragState = dragX,
                            thresholdPx = thresholdPx,
                        )
                    }
                    val current = state.current
                    if (current != null) {
                        // 登场缩放: 从后卡刚才的缩放接续到 1, 切图不跳变。
                        val enterScale = remember(current.path) {
                            Animatable(enterFromScale)
                        }
                        LaunchedEffect(current.path) {
                            enterScale.animateTo(1f, AppMotion.cardEnter)
                        }
                        SwipeCard(
                            photo = current,
                            url = state.displayUrl,
                            imageLoader = imageLoader,
                            retryNonce = state.reloadNonce,
                            onLoaded = { vm.onDefaultLoaded() },
                            onFailed = { scope.launch { vm.onDefaultFailed(it) } },
                            modifier = Modifier.graphicsLayer {
                                // 只读绘制层: 拖动/回弹/缩放的每一帧不触发整页重组。
                                // 缩放以卡片中心为原点, 偏移已含锚点补偿(CardZoom)。
                                translationX = dragX.floatValue + zoomXAnim.value
                                translationY = dragY.floatValue + zoomYAnim.value
                                scaleX = enterScale.value * zoomScaleAnim.value
                                scaleY = enterScale.value * zoomScaleAnim.value
                                rotationZ = swipeCardRotationDeg(dragX.floatValue)
                            },
                        )
                    }
                    // 飞出层: 已决策的卡片带松手速度飞出屏外, 与下一张的拖动互不阻塞。
                    for (flying in flyingCards) {
                        key(flying.id) {
                            FlyingSwipeCard(
                                flying = flying,
                                imageLoader = imageLoader,
                                screenWidthPx = screenWidthPx,
                                onDone = {
                                    flyingCards = flyingCards.filterNot { it.id == flying.id }
                                },
                            )
                        }
                    }

                    // 拖到哪一侧就预告那一侧的动作(过阈值前后都看得见"松手会发生什么")。
                    // 用 derivedStateOf 只在**方向变化**时重组; 透明度则由角标自己在
                    // graphicsLayer 里读 dragX, 不跟手指逐帧重组。
                    val dragging by remember(dragX, thresholdPx) {
                        derivedStateOf {
                            swipeDirectionFor(dragX.floatValue, thresholdPx) ?: when {
                                dragX.floatValue > 0f -> SwipeDirection.Right
                                dragX.floatValue < 0f -> SwipeDirection.Left
                                else -> null
                            }
                        }
                    }
                    val dragDirection = dragging
                    if (dragDirection != null && thresholdPx > 0f) {
                        SwipeBadge(
                            direction = dragDirection,
                            action = config.actionFor(dragDirection),
                            dragState = dragX,
                            thresholdPx = thresholdPx,
                        )
                    }

                    // 这一张的图**真的没取到**: 有话 + 有动作, 绝不是白屏(与查看器同一张卡)
                    val error = state.error
                    if (error != null) {
                        ViewerErrorCard(
                            error = error,
                            onRetry = { vm.retryDefault() },
                            onReloadFolder = {
                                onReloadFolder()
                                onClose()
                            },
                            onClose = onClose,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .padding(bottom = 8.dp),
                        )
                    }

                    if (state.loading && error == null) {
                        CircularProgressIndicator(
                            modifier = Modifier.align(Alignment.Center).size(36.dp),
                            strokeWidth = 3.dp,
                        )
                    }
                }

                // 画质上界必须明示(与查看器同一句话: RAW 的默认档只是相机内嵌的那张小预览)。
                // 默认收成一行，全文点「详情」。
                val hint = state.hint
                if (hint != null) {
                    QuietText(
                        text = hint,
                        collapsedLines = 1,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 2.dp),
                    )
                }

                // ── 写入结果: 失败卡 > 滑卡那句话 > 撤销那句话 > "未同步"短提示 ──
                // (滑卡与撤销两句话**共用同一格**: 后发生的那次操作会清掉前一句 —— 两句话都在讲
                //  同一张照片刚刚发生了什么, 同时显示必然有一句是过期的。)
                val writeFailure = state.writeFailure
                val swipeNote = state.swipeNote
                val undoNote = state.undoNote
                val guardNote = state.ratingGuardNote
                val unsyncedNote = state.unsyncedNote
                when {
                    writeFailure != null -> WriteFailureCard(
                        head = state.writeHead.orEmpty(),
                        text = state.writeText.orEmpty(),
                        action = state.writeAction,
                        actionLabel = state.writeActionLabel.orEmpty(),
                        onRetry = { scope.launch { vm.retryCurrent() } },
                        onReloadFolder = {
                            onReloadFolder()
                            onClose()
                        },
                        onReconnect = onClose,
                        onDismiss = { vm.dismissWriteFailure() },
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    )

                    // "已保留 · 保持 5★" —— 命中"不降级"那一支时**没有写入**, 但必须给出反馈
                    swipeNote != null -> Text(
                        swipeNote,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 4.dp),
                    )

                    // "已撤销" —— 只有服务端确认了才会说这句(见 UndoStack.undoMessage)
                    undoNote != null -> Text(
                        undoNote,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 4.dp),
                    )

                    // 一次手点星级被**拦下**了(这台手机不知道电脑上是几星) —— 与滑卡那句"瞎写被拦下"
                    // 同一类反馈: 不说出来用户只会以为点了没反应。
                    guardNote != null -> Text(
                        guardNote,
                        style = MaterialTheme.typography.bodySmall,
                        color = p.pending,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 4.dp),
                    )

                    unsyncedNote != null -> Text(
                        unsyncedNote,
                        style = MaterialTheme.typography.bodySmall,
                        color = p.pending,
                        modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 4.dp),
                    )
                }

                // 超顶警告: 与待重试面板逐字同文案、同组件(AppErrorCard,
                // zinc 底 + 品牌色系由主题调色板给), 不另写一句/另做一种样式。
                if (pendingOverflow) {
                    AppErrorCard(
                        head = "待重试已满",
                        text = PENDING_OVERFLOW_MESSAGE,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
                    )
                }

                // 底部: 星级 + 色标(滑卡做三态取舍, 星级做细分) —— 与查看器同一个组件。
                // ⚠️ 这一页开了 advanceOnWriteSuccess, 所以**手点**星级/色标也会在写成功后前进:
                // 那是 M2′ 为滑卡页装的规则("打完一张自动到下一张"), 真机上顺不顺手见 UNVERIFIED。
                RatingBar(
                    rating = state.rating,
                    label = state.label,
                    // 电脑上是几星(三态): 一次 1..5 星的绝对赋值在"不知道"时会被拦下(见 setRating)。
                    desktopRating = state.desktopRating,
                    desktopRatingFromWrite = state.desktopRatingFromWrite,
                    enabled = true,
                    writing = state.writing,
                    onRating = { stars -> scope.launch { vm.setRating(stars) } },
                    onLabel = { label -> scope.launch { vm.setLabel(label) } },
                )
            }
        }
    }
}

/**
 * 后面那张卡的**轮廓**: 同一张图、缩一点、压暗 —— 让"下面还有"这件事看得见,
 * 也让下一张提前进 Coil 的缓存(它的 URL 与显示用的那张**逐字同源**, 所以不会多拉一次)。
 */
@Composable
private fun SwipeCardBack(
    photo: ViewerPhoto,
    url: String,
    imageLoader: ImageLoader,
    dragState: State<Float>,
    thresholdPx: Float,
) {
    val p = LocalPhotoPalette.current
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .padding(AppSpacing.md)
            .graphicsLayer {
                // 随当前卡拖动连续登场: 拖到决策线时正好就位, 松手不跳变。
                val progress = swipeBackCardProgress(dragState.value, thresholdPx)
                val scale = swipeBackCardScale(progress)
                scaleX = scale
                scaleY = scale
                alpha = swipeBackCardAlpha(progress)
            },
        shape = RoundedCornerShape(AppRadius.card),
        color = p.s2,
    ) {
        AsyncImage(
            model = url,
            imageLoader = imageLoader,
            // 读屏只念当前这张(下面那张是"还有一张"的视觉暗示, 不是内容)
            contentDescription = null,
            contentScale = ContentScale.Fit,
            placeholder = ColorPainter(p.fill),
            modifier = Modifier.fillMaxSize(),
        )
    }
}

/** 当前这张卡: 图 + 文件名(读屏念得到是哪一张)。 */
@Composable
private fun SwipeCard(
    photo: ViewerPhoto,
    url: String,
    imageLoader: ImageLoader,
    retryNonce: Int,
    onLoaded: () -> Unit,
    onFailed: (Throwable?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val p = LocalPhotoPalette.current
    Surface(
        modifier = modifier.fillMaxSize().padding(AppSpacing.md),
        shape = RoundedCornerShape(AppRadius.card),
        color = p.s2,
    ) {
        Box(modifier = Modifier.fillMaxSize()) {
            // key(retryNonce): 「重试」要真的重建这一张(URL 不变时 Coil 不会自己重发)
            key(retryNonce) {
                val ctx = LocalContext.current
                AsyncImage(
                    model = remember(url) {
                        ImageRequest.Builder(ctx).data(url)
                            .crossfade(false)
                            .build()
                    },
                    imageLoader = imageLoader,
                    contentDescription = photo.displayName,
                    contentScale = ContentScale.Fit,
                    placeholder = ColorPainter(p.fill),
                    error = ColorPainter(p.errorSoft),
                    onSuccess = { onLoaded() },
                    onError = { onFailed(it.result.throwable) },
                    modifier = Modifier.fillMaxSize(),
                )
            }
            Text(
                text = photo.displayName,
                style = MaterialTheme.typography.labelMedium,
                color = p.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(AppSpacing.sm)
                    .clip(RoundedCornerShape(AppRadius.badge))
                    .background(p.s0.copy(alpha = 0.78f))
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            )
        }
    }
}

/**
 * 拖动方向上的那枚角标(保留 = 绿 / 废弃 = 红)。
 *
 * 位置跟着**手指方向**走(与照片浏览器的普遍直觉一致): 向右拖时章盖在左上, 向左拖盖在右上。
 * 章上的字来自 [SwipeAction], 所以配成"左右互换"时它会跟着换 —— **绝不**写死"右滑=保留"。
 */
@Composable
private fun BoxScope.SwipeBadge(
    direction: SwipeDirection,
    action: SwipeAction,
    dragState: State<Float>,
    thresholdPx: Float,
) {
    val p = LocalPhotoPalette.current
    val keep = action == SwipeAction.Keep
    Surface(
        color = if (keep) p.accent else p.error,
        shape = RoundedCornerShape(AppRadius.row),
        modifier = Modifier
            .align(if (direction == SwipeDirection.Right) Alignment.TopStart else Alignment.TopEnd)
            .padding(20.dp)
            .graphicsLayer {
                val progress = abs(dragState.value) / thresholdPx
                alpha = progress.coerceIn(0f, 1f)
                // 过线时轻微过冲长大: "算数了"眼睛也要看得见。
                val scale = swipeBadgeScale(progress)
                scaleX = scale
                scaleY = scale
                rotationZ = if (direction == SwipeDirection.Right) -6f else 6f
            },
    ) {
        Text(
            text = actionWord(action),
            // 压在绿/红实底上, 恒白是照片上的固定搭配, 不跟主题走。
            color = Color.White,
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
        )
    }
}

/** 顶部: 文件名 · (i/N) + 「撤销 N」+「待重试 N」/「未同步 N 张」+「关闭」。 */
@Composable
private fun SwipeTopBar(
    title: String,
    unsyncedLabel: String?,
    /** 持久队列里真的待重试的项数(角标画的数, 见 [SwipeScreen])。 */
    pendingCount: Int,
    onOpenPending: () -> Unit,
    undoCount: Int,
    onUndo: () -> Unit,
    writing: Boolean,
    onRetryUnsynced: () -> Unit,
    onClose: () -> Unit,
) {
    val p = LocalPhotoPalette.current
    AppInlineTopBar(
        title = title,
        container = Color.Black,
        navigation = {
            AppIconButton(
                icon = AppIcons.Close,
                contentDescription = "关闭",
                onClick = onClose,
                tint = p.textPrimary,
            )
        },
        actions = {
            // 撤销: **步数看得见**(为 0 / 正在写时禁用)—— 一个永远可点却什么都不做的按钮
            // 比没有这个按钮更坏。
            // 撤销步数变化时按钮轻微弹一下: 连续滑卡时眼睛不用找它在哪。
            val undoScale = remember { Animatable(1f) }
            LaunchedEffect(undoCount) {
                if (undoCount > 0) {
                    undoScale.snapTo(1.18f)
                    undoScale.animateTo(1f, AppMotion.bouncy)
                }
            }
            Box(
                modifier = Modifier.graphicsLayer {
                    scaleX = undoScale.value
                    scaleY = undoScale.value
                },
            ) {
                AppTextButton(
                    text = if (undoCount > 0) "撤销 $undoCount" else "撤销",
                    onClick = onUndo,
                    enabled = undoCount > 0 && !writing,
                    color = p.textSecondary,
                )
            }
            // 角标**本身就是按钮**: 点一下打开重试面板(那里能逐项看原因、逐项重试、放弃);
            // 没有动作的警告等于没警告。显示什么就按什么 —— 判定在 [topBarBadge] 一处。
            val badge = topBarBadge(pendingCount = pendingCount, unsyncedLabel = unsyncedLabel)
            if (badge != null) {
                PendingBadgeButton(
                    badge = badge,
                    enabled = !writing,
                    onOpenPanel = onOpenPending,
                    onRetryUnsynced = onRetryUnsynced,
                )
            }
        },
    )
}

/**
 * 手势语义那一排: 当前映射的一句话 + 三档写入方式 + 左右互换。
 *
 * 配置**可改**就必须**看得见**: 改了不显示的话, 用户只能靠试才知道现在右滑写什么。
 */
@Composable
private fun SwipeConfigRow(config: SwipeConfig, onConfig: (SwipeConfig) -> Unit) {
    // 写入方式不是每张都要看的东西：默认只留一行手势图例，点「写入方式」才展开。
    var open by remember { mutableStateOf(false) }
    val p = LocalPhotoPalette.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            // end 只留 sm: 按钮文字右缘 = sm + 按钮内边距 12 = page, 与图例左缘同一条参考线
            .padding(start = AppSpacing.page, end = AppSpacing.sm),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = swipeLegend(config),
                style = MaterialTheme.typography.bodySmall,
                color = p.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            AppTextButton(
                text = if (open) "收起" else "写入方式",
                onClick = { open = !open },
                color = p.textSecondary,
            )
        }
        AnimatedVisibility(
            visible = open,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Column {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (mode in SwipeMode.entries) {
                        AppFilterChip(
                            selected = mode == config.mode,
                            onClick = { onConfig(config.copy(mode = mode)) },
                            label = modeName(mode),
                        )
                        Spacer(Modifier.width(6.dp))
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Spacer(Modifier.weight(1f))
                    AppTextButton(
                        text = "左右互换",
                        onClick = { onConfig(config.reversed()) },
                        color = p.accentText,
                    )
                }
            }
        }
    }
}

/** 一张正在飞出的卡片的快照: 画面与松手物理都在决策那一刻捕获。 */
private data class FlyingCard(
    val id: String,
    val photo: ViewerPhoto,
    val url: String,
    val startX: Float,
    val startY: Float,
    val velocityX: Float,
    val velocityY: Float,
    val direction: SwipeDirection,
)

/**
 * 飞出层的一张卡: 从松手位置、带松手速度飞出屏外。
 *
 * 弹簧临界阻尼([AppMotion.cardFlyOut])保证不回头; 初速度继承让快甩与
 * 慢拖过线是两种自然手感。飞完自移除。图走缓存(刚显示过), 不发新请求。
 */
@Composable
private fun FlyingSwipeCard(
    flying: FlyingCard,
    imageLoader: ImageLoader,
    screenWidthPx: Float,
    onDone: () -> Unit,
) {
    val animX = remember(flying.id) { Animatable(flying.startX) }
    val animY = remember(flying.id) { Animatable(flying.startY) }
    LaunchedEffect(flying.id) {
        launch {
            animY.animateTo(
                targetValue = flying.startY + flying.velocityY * 0.25f,
                animationSpec = AppMotion.cardFlyOut,
                initialVelocity = flying.velocityY,
            )
        }
        animX.animateTo(
            targetValue = swipeFlyOutTargetPx(flying.direction, screenWidthPx),
            animationSpec = AppMotion.cardFlyOut,
            initialVelocity = flying.velocityX,
        )
        onDone()
    }
    SwipeCard(
        photo = flying.photo,
        url = flying.url,
        imageLoader = imageLoader,
        retryNonce = 0,
        onLoaded = {},
        onFailed = {},
        modifier = Modifier.graphicsLayer {
            translationX = animX.value
            translationY = animY.value
            rotationZ = swipeCardRotationDeg(animX.value)
        },
    )
}
