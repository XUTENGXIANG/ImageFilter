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
import androidx.compose.ui.graphics.Color
import com.imagefilter.mobile.ui.theme.ImageFilterTheme
import com.imagefilter.mobile.ui.theme.LocalPhotoPalette
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.ColorPainter
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import com.imagefilter.mobile.data.Pairing
import com.imagefilter.mobile.data.WriteAction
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
 *   · **双指捏合** → 进入查看态, 此时单指 = 平移, **滑卡禁用**;
 *   · 缩回原始比例(1x)→ 恢复滑卡;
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
                urls.forEach { url ->
                    imageLoader.enqueue(ImageRequest.Builder(context).data(url).build())
                }
            },
        )
    }
    val state by vm.state.collectAsState()

    /**
     * 手指带动的水平偏移。
     *
     * 拖动必须是**逐事件直接写值**（`floatValue`），不能在 `awaitEachGesture` 的受限协程里
     * `snapTo` —— 那个作用域不允许调用会真正挂起的函数。松手时才启动一次
     * [Animatable.animateTo]：从当前位移弹回 0，`dragSettle` 只做一次轻微过冲后停稳。
     *
     * 每一帧只在 `graphicsLayer` 里读 [dragX]，不把整页重组掉；这就是之前掉帧的来源。
     * `remember(currentPath)`：写入成功换下一张时，新卡片从全新的 0 开始，不继承上一张的回弹。
     */
    val currentPath = state.current?.path
    val dragX = remember(currentPath) { mutableFloatStateOf(0f) }
    val settleJob = remember { mutableStateOf<Job?>(null) }
    /**
     * 松手后**等回弹播完**才提交的决策。网络一快时, 旧代码会在回弹还没播完就把卡片换掉,
     * 看起来就是"松手直接跳帧消失"。这里把决策押后到 spring 结束; 如果用户立刻开始下一次
     * 拖拽, 新一次 [awaitFirstDown] 会先把这份决策补交, 不会丢。
     */
    var pendingSwipe by remember(currentPath) { mutableStateOf<SwipeDirection?>(null) }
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
    LaunchedEffect(state.writing) {
        if (!state.writing) pendingCount = pending.snapshot().count
    }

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
                        .pointerInput(vm, dragX) {
                            awaitEachGesture {
                                awaitFirstDown(requireUnconsumed = true)
                                // 新手指打断回弹: 先补交上一次还没提交的决策, 再跟这一次。
                                settleJob.value?.cancel()
                                val interrupted = pendingSwipe
                                pendingSwipe = null
                                if (interrupted != null && !vm.state.value.writing) {
                                    scope.launch { vm.swipe(interrupted, config) }
                                }
                                var dragged = 0f
                                var pinched = false
                                var released = false
                                while (!released) {
                                    val event = awaitPointerEvent()
                                    val zoom = event.calculateZoom()
                                    val pan = event.calculatePan()
                                    when {
                                        // ① 双指(或它残留的比例变化)→ 缩放 / 进出查看态
                                        zoom != 1f -> {
                                            pinched = true
                                            dragged = 0f
                                            dragX.floatValue = 0f
                                            vm.onTransform(zoom = zoom, panX = 0f, panY = 0f)
                                        }
                                        // ② 查看态: 单指**平移**, 绝不滑卡(缩回 1x 时 applyZoom 自动归位)
                                        pinched || vm.state.value.isViewing ->
                                            vm.onTransform(zoom = 1f, panX = pan.x, panY = pan.y)
                                        // ③ 决策态: 卡片跟手(直接写值, 不挂起)
                                        else -> {
                                            val before = abs(dragged)
                                            dragged += pan.x
                                            dragX.floatValue = dragged
                                            // 刚越过 25% 阈值时给一次"过线"触觉 —— 只响一次,
                                            // 不是每帧; 用户的眼睛在看照片, 手指需要知道"这一滑算数"。
                                            if (before < thresholdPx && abs(dragged) >= thresholdPx) {
                                                haptics.threshold()
                                            }
                                        }
                                    }
                                    if (event.changes.none { it.pressed }) {
                                        released = true
                                    } else {
                                        // 这一下由我们管: 全部吃掉, 免得别的控件跟着动
                                        event.changes.forEach { it.consume() }
                                    }
                                }
                                // 松手: 过阈值才决策; **无论决策与否, 卡片都先弹回原位**。
                                // 只有这一段在普通协程里做 spring —— 受限的手势作用域里不做挂起调用。
                                val direction = if (pinched || vm.state.value.isViewing) {
                                    null
                                } else {
                                    swipeDirectionFor(dragged, thresholdPx)
                                }
                                pendingSwipe = direction
                                settleJob.value?.cancel()
                                settleJob.value = scope.launch {
                                    // 从松手时的当前位置起步(不是从 0), 这样短拖/长拖都不会跳。
                                    val anim = Animatable(dragX.floatValue)
                                    anim.animateTo(
                                        targetValue = 0f,
                                        animationSpec = AppMotion.dragSettle,
                                    ) {
                                        dragX.floatValue = value
                                    }
                                    // 回弹**播完**才提交决策: 否则网络快时卡片会在动画中途消失。
                                    // 写入放在 scope 里(不是这个 job), 这样换张时取消回弹 job
                                    // 不会顺手取消一次已经在飞的网络请求。
                                    val toCommit = pendingSwipe
                                    pendingSwipe = null
                                    if (toCommit != null && !vm.state.value.writing) {
                                        scope.launch { vm.swipe(toCommit, config) }
                                    }
                                }
                            }
                        },
                ) {
                    val next = state.photos.getOrNull(state.index + 1)
                    if (next != null) {
                        // 后面那张: 只画个轮廓(它在 Coil 里已经被预取, 所以滑过去是瞬时的)
                        SwipeCardBack(photo = next, url = vm.defaultUrlAt(state.index + 1).orEmpty(), imageLoader = imageLoader)
                    }
                    val current = state.current
                    if (current != null) {
                        SwipeCard(
                            photo = current,
                            url = state.displayUrl,
                            imageLoader = imageLoader,
                            retryNonce = state.reloadNonce,
                            onLoaded = { vm.onDefaultLoaded() },
                            onFailed = { scope.launch { vm.onDefaultFailed(it) } },
                            modifier = Modifier.graphicsLayer {
                                // 只读绘制层: 拖动/回弹的每一帧不触发整页重组。
                                translationX = dragX.floatValue
                                // 轻微旋转: 纯观感。没有它, 卡片更像"平移的图片"而不是"被甩出去的卡片"
                                rotationZ = dragX.floatValue / 60f
                            },
                        )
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

                // 底部: 星级 + 色标(滑卡做三态取舍, 星级做细分) —— 与查看器同一个组件。
                // ⚠️ 这一页开了 advanceOnWriteSuccess, 所以**手点**星级/色标也会在写成功后前进:
                // 那是 M2′ 为滑卡页装的规则("打完一张自动到下一张"), 真机上顺不顺手见 UNVERIFIED。
                RatingBar(
                    rating = state.rating,
                    label = state.label,
                    // 电脑上是几星(三态): 一次 1..5 星的绝对赋值在"不知道"时会被拦下(见 setRating)。
                    desktopRating = state.desktopRating,
                    desktopRatingFromWrite = state.desktopRatingFromWrite,
                    enabled = !state.writing,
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
private fun SwipeCardBack(photo: ViewerPhoto, url: String, imageLoader: ImageLoader) {
    val p = LocalPhotoPalette.current
    Surface(
        modifier = Modifier
            .fillMaxSize()
            .padding(AppSpacing.md)
            .graphicsLayer {
                scaleX = 0.94f
                scaleY = 0.94f
                alpha = 0.72f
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
                AsyncImage(
                    model = url,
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
                alpha = (abs(dragState.value) / thresholdPx).coerceIn(0f, 1f)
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
            AppTextButton(
                text = if (undoCount > 0) "撤销 $undoCount" else "撤销",
                onClick = onUndo,
                enabled = undoCount > 0 && !writing,
                color = p.textSecondary,
            )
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
            .padding(horizontal = AppSpacing.page),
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
