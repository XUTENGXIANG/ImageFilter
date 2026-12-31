// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
package com.imagefilter.mobile.data

import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/**
 * 全局唯一的 OkHttpClient 工厂。
 *
 * 为什么只有一个: Coil 与 [ApiClient] 必须共用它 —— 否则鉴权头要装两遍(迟早漏一处),
 * 而且连接池/线程池会翻倍。生产路径上**取实例**用 [SharedHttpClient.forToken]
 * (它保证同一枚 token 只有**一个**实例), 见 M1′ Task 5 的 `GridScreen`/`rememberAppImageLoader`。
 *
 * ⚠️ **鉴权头只在这里装一次**。所以自己造 `OkHttpClient()` 传给 [ApiClient] 就等于
 * 把 token 丢了 —— 注入 client 时必须用本函数(测试也一样)。
 *
 * 超时按"最慢的真实操作"定: 服务端首次预览 RAW 要做全解码(数秒) + 降采样,
 * 所以 readTimeout 给到 60s; 连接超时短(网络断了要尽快报错, 别让用户干等)。
 *
 * 图片调度上限: 每主机最多 [IMAGE_MAX_REQUESTS_PER_HOST] 个并发 —— 与桌面端
 * 媒体背压(缩略图4/预览2/高清1)同量级。客户端不限流的话, 网格快速滚动能
 * 在 OkHttp 队列里堆几十个请求, 当前图和评分同步都要排在它们后面。
 */
const val IMAGE_MAX_REQUESTS_PER_HOST = 4

/** API(JSON/评分同步)调度上限: 与图片分开排队, 见 [SharedHttpClient.apiForToken]。 */
const val API_MAX_REQUESTS_PER_HOST = 4

fun buildHttpClient(token: String?): OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(30, TimeUnit.SECONDS)
    .dispatcher(
        Dispatcher().apply {
            maxRequests = IMAGE_MAX_REQUESTS_PER_HOST * 2
            maxRequestsPerHost = IMAGE_MAX_REQUESTS_PER_HOST
        },
    )
    .addInterceptor { chain ->
        val b = chain.request().newBuilder()
        if (!token.isNullOrEmpty()) b.header("Authorization", "Bearer $token")
        chain.proceed(b.build())
    }
    .build()

/**
 * **按 token 记忆**的客户端 —— Coil 用 [forToken], [ApiClient] 用 [apiForToken]。
 *
 * 两者是**同一个连接池、同一套鉴权拦截器**([apiForToken] 是 [forToken] 的
 * `newBuilder()` 克隆), 唯一分开的是 **Dispatcher(排队)**:
 * OkHttp 的队列是 FIFO 且没有优先级, 图片请求(RAW 预览可达数秒)与评分
 * 同步共用一个队列时, 一次评分要等前面几张图全部下完 —— 评分同步
 * P95≤1s 的预算就死在这里。分开排队后评分永远有自己的车道,
 * 而"JSON 通、图片 401"那种分裂仍然在结构上不成立(拦截器只装一处,
 * 克隆逐字继承; 连接池共享, 连接复用不翻倍)。
 *
 * 为什么不是每处各调一次 [buildHttpClient]: 那样"共用客户端"就只是一句注释,
 * 每个调用点各拿一个实例(连接池/线程池翻倍)。同一枚 token 永远返回
 * 同一对实例; token 变了(**重新配对**)才换新的 —— 所以旧 token 绝不会
 * 被复用到新的配对会话上。
 *
 * 只记忆**最近一个** token: 本 App 同时只存一份配对信息([PairingStore] 的单份语义),
 * 不需要一张会无限增长的 map。
 */
object SharedHttpClient {
    private val lock = Any()
    private var memoToken: String? = null
    private var memo: OkHttpClient? = null
    private var memoApi: OkHttpClient? = null

    /** 图片(Coil)那一枚。 */
    fun forToken(token: String?): OkHttpClient = synchronized(lock) {
        val cached = memo
        if (cached != null && memoToken == token) return cached
        buildHttpClient(token).also {
            memoToken = token
            memo = it
            memoApi = null
        }
    }

    /**
     * API(JSON/评分同步)那一枚: 与 [forToken] 共享连接池与鉴权拦截器,
     * 独立 Dispatcher 车道。同一枚 token 永远是同一个实例。
     */
    fun apiForToken(token: String?): OkHttpClient = synchronized(lock) {
        val image = forTokenLocked(token)
        val cached = memoApi
        if (cached != null && memoToken == token) return cached
        image.newBuilder()
            .dispatcher(
                Dispatcher().apply {
                    maxRequests = API_MAX_REQUESTS_PER_HOST * 2
                    maxRequestsPerHost = API_MAX_REQUESTS_PER_HOST
                },
            )
            // API 读超时比图片短得多: 评分同步等 60s 没有意义,
            // 失败要尽快落进待重试队列并亮角标, 而不是让用户干等。
            .readTimeout(15, TimeUnit.SECONDS)
            .build()
            .also { memoApi = it }
    }

    private fun forTokenLocked(token: String?): OkHttpClient {
        val cached = memo
        if (cached != null && memoToken == token) return cached
        return buildHttpClient(token).also {
            memoToken = token
            memo = it
            memoApi = null
        }
    }
}
