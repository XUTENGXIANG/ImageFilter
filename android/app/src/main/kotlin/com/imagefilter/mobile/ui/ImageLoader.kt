// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile.ui

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import coil3.ImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.Disposable
import coil3.request.ImageRequest
import coil3.request.crossfade
import com.imagefilter.mobile.data.SharedHttpClient
import okio.Path.Companion.toOkioPath

/**
 * Coil 缓存**硬顶**(字节): 内存 64MiB / 磁盘 256MiB。
 *
 * 为什么写死而不是用 Coil 默认(内存按设备内存百分比、磁盘 250MB 量级):
 *   · 内存: 预览图 2048 长边解码后约 8–16MB 一张, 默认百分比在低内存
 *     手机上会把网格+滑卡+查看器三处缓存撑到被系统杀进程; 64MiB 够
 *     当前卡+后 2 张+一屏缩略图, 再多只是把旧图留在内存里不用。
 *   · 磁盘: 256MiB 约装几百张预览/几千张缩略图, 命中秒开; 再大是拿
 *     用户存储换边际命中率, 而且清缓存时更痛。
 * 顶是硬的: 超了 Coil 按 LRU 淘汰最旧的, 不会无限增长。
 */
const val IMAGE_MEMORY_CACHE_BYTES = 64L * 1024 * 1024
const val IMAGE_DISK_CACHE_BYTES = 256L * 1024 * 1024

/**
 * 缩略图用的**全局唯一** ImageLoader。
 *
 * **必须与 [com.imagefilter.mobile.data.ApiClient] 共用同一个 OkHttpClient** ——
 * 取实例只用 [SharedHttpClient.forToken]: 同一枚 token 永远返回**同一个实例**, 所以
 * 缩略图与 JSON 走的是同一套鉴权拦截器(规格 §4.2/§5.2 的"鉴权头只装一处")。
 * 各建一个客户端会出现"JSON 接口能通、图片 401"这种极难查的分裂。
 *
 * 别在这里 `OkHttpClient()`: 那是一个**没有 Bearer 头**的客户端 —— 网格会安静地
 * 每格都失败, 而 JSON 那侧一切正常。
 *
 * `remember(token)` 是关键: 重新配对(token 变了)必须换掉整个 ImageLoader, 否则
 * Coil 会继续拿旧 token 去要图(而 JSON 那侧已经用新 token 了)。
 */
@Composable
fun rememberAppImageLoader(token: String): ImageLoader {
    val context = LocalContext.current
    val client = remember(token) { SharedHttpClient.forToken(token) }
    return remember(client) {
        ImageLoader.Builder(context)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { client })) }
            .memoryCache {
                MemoryCache.Builder()
                    .maxSizeBytes(IMAGE_MEMORY_CACHE_BYTES)
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(context.cacheDir.resolve("image_cache").toOkioPath())
                    .maxSizeBytes(IMAGE_DISK_CACHE_BYTES)
                    .build()
            }
            .crossfade(true)
            .build()
    }
}

/**
 * 邻图预取的**优先级闸门**: 当前图绝对优先, 邻图可取消。
 *
 * 规则: 新一批预取到来时, 上一批还没完成的预取全部取消 —— 用户已经
 * 滑过去了, 那些图不再是"邻图", 继续拉只会和当前图抢桌面端的媒体
 * 并发额度(缩略图4/预览2/高清1 背压)和局域网带宽。
 * 当前图的请求走 AsyncImage 自己那条, 从不进这个闸门, 所以永远不会
 * 被预取取消误伤。
 */
class PrefetchGate {
    private var inFlight: List<Disposable> = emptyList()

    /** 取消上一批未完成的预取, 排入新一批。 */
    fun replace(loader: ImageLoader, requests: List<ImageRequest>) {
        cancelAll()
        inFlight = requests.map { loader.enqueue(it) }
    }

    fun cancelAll() {
        inFlight.forEach { it.dispose() }
        inFlight = emptyList()
    }

    /** 还在飞的预取数(测试/诊断)。 */
    fun inFlightCount(): Int = inFlight.count { !it.isDisposed }
}

/**
 * 造一批邻图预取请求: 默认档 URL(调用方保证), 尺寸钳到屏幕宽量级。
 *
 * 不给 size 的预取会按预览原尺寸(2048)解码进内存缓存, 三张就吃掉
 * 大半内存顶; 给了 size 后磁盘缓存仍存原始编码(命中后解码到显示
 * 尺寸很快), 内存里只留屏幕需要的大小。
 */
fun prefetchRequests(
    context: Context,
    urls: List<String>,
    targetWidthPx: Int,
): List<ImageRequest> = urls.map { url ->
    ImageRequest.Builder(context)
        .data(url)
        .apply { if (targetWidthPx > 0) size(targetWidthPx, targetWidthPx) }
        .crossfade(false)
        .build()
}
