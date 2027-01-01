# ImageFilter 交接与上手（单一文档）

> **给接手的新会话/协作者**：读完这一份即可开始改代码。深度证据（每条问题的代码行号、标定过程、社区调研来源）在 [ImageFilter-架构与机制走查.md](archive/ImageFilter-架构与机制走查.md)（已归档，写于 v1.0.1，结论以本文为准）。
>
> 最后更新：2026-12-27 · 版本 `1.4.0` · 分支 `master`（HEAD 见 `git log`，含审查批 4 提交与 1.4.0 版本/依赖/签名声明）
>
> **开发范围（2026-12-26 起）**：**Windows 单线开发**。macOS / Android 不再
> 测试、不再新增内容；文中涉及它们的历史记录保留备查，不作为待办。
>
> **版本边界**：本文主体写于 v1.0.1，头部、代码地图与 §6 已于 2026-12-27
> 对齐 v1.4.0（行数与命令数为当日实测）；1.1–1.4 的增量细节仍见
> [项目日志](ImageFilter-项目日志.md) §七 / §十一–§十九。§6 每项已逐项
> 对照当前代码复核并标注结论。

---

## 0. 30 秒速览

| 维度 | 事实 |
|---|---|
| 是什么 | SD 卡/相机照片的**初筛导入工具**：插卡 → 秒级预览 → 星级/AI 废片筛选 → 按模板归档。全程本地处理 |
| 形态 | Tauri 2 桌面应用 + 内嵌 axum 图库服务 + Android Compose 客户端；单窗口 1200×800、**无边框 + transparent**，标题栏 React 自绘 |
| 技术栈 | 前端 React 19 + TS 5.7 + Tailwind 4 + `@base-ui/react` + IconPark + i18next（无状态库/路由/动画库）；后端 Rust + rawler/WIC/tinydng(DNG) + zune-jpeg + **image_hasher** + kamadak-exif + tokio + sqlx(SQLite) + rayon + axum/mDNS；手机 Kotlin + Compose + Coil 3 + OkHttp |
| 规模 | 后端约 21.6k 行 Rust（`src-tauri/src`，含测试）+ 前端约 18.8k 行 TS/TSX + Android 约 29k 行 Kotlin（含测试，历史存量）+ 一个 C++ DNG 桥接（2026-12-27 实测） |
| 测试 | Rust `cargo test --lib` **202 通过 + 4 忽略** + `server_contract` **61**（2026-12-26 Linux 实测；契约测试中 1 条只读边车用例依赖 Windows 语义，Linux 上不成立，见 §6 复核说明）；前端 `tsc` / `vite build` 通过 + vitest 5（`src/__tests__/` 26 个文件，纯函数级） |
| 已知缺口 | **Lightroom HDR/全景合成的 JPEG XL DNG 无法预览**（见 §4.1）；§6 仍开项见该节复核结论；macOS / Android 已移出开发范围，不再验证 |

**1.1–1.2 增量**：Lightroom 衔接、XMP 边车、mDNS 配对 + 浅色主题、高清预览提速、
竖屏方向修复、目录计数口径、Android 客户端与图库服务。细节见
[项目日志](ImageFilter-项目日志.md) §七 / §十一–§十四。

**一句话架构**：单页三栏（左设备树 / 中网格 / 右 EXIF）+ 全屏查看器；业务状态全部收敛在 `useScanner()`，经 48 个 Tauri command 命令式取数，长任务用 `Channel` 流式回推进度。

```
┌──────────────────────── WebView (React 19) ─────────────────────────┐
│ TitleBar │ FloatingPanel(左) │ 网格+PhotoToolbar+ImportBar │ EXIF(右) │
│   └── useScanner()   ← 唯一业务状态源（设备/树/照片/勾选/星级/导入/分析）│
│   └── PhotoViewer    ← 独立状态机（渐进加载 + 缩放/旋转/评分）          │
└───────┬────────────────────────────────────────────────┬────────────┘
        │ invoke(Tauri commands) + Channel(进度)           │ asset://（图片字节）
┌───────▼────────────────────────────────────────────────▼────────────┐
│ Rust: scanner{drives,browse,exif,images} analyzer importer db        │
│  解码链: 内嵌JPEG(整读) → WIC(系统 codec) → rawler 全解码 → tinydng   │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 1. 跑起来（含所有已知坑）

```bash
cd A:\tenent
npx tauri dev          # Vite(1420) + Rust 增量编译 + 自动弹窗
npx tauri build        # 产物在 src-tauri/target/release/bundle/
cargo test --lib       # 在 src-tauri/ 下执行；202 通过 + 4 忽略（2026-12-26 实测，见 §6 复核附注）
```

| 坑 | 现象 / 处理 |
|---|---|
| **端口 1420 被占** | 旧 vite 进程不会随窗口关闭退出 → `beforeDevCommand terminated with non-zero status`。`netstat -ano \| findstr :1420` 找 PID，`taskkill /PID <PID> /F` 后重启 |
| **dev 被临时文件搞崩** | 同一个报错还有另一个来源：某些工具/编辑器**原子保存**（先写 `.xxx.<pid>.<uuid>.tmpdir/xxx.tmp` 再改名）时，Vite watcher 去 watch 正被占用的临时文件会抛**未捕获的 EBUSY** 并直接终止 dev。已在 `vite.config.ts` 的 `watch.ignored` 里加 `**/.*.tmpdir/**` 与 `**/*.tmp` 兜住；若仍遇到，重跑 `npx tauri dev` 即可（与代码无关） |
| **改 profile 后的链接失败** | 出现 `LNK2019: 无法解析的外部符号 anon.*.llvm.*`（cdylib 链接失败，而 rlib 测试能过）→ 是残留的过期增量产物，`cargo clean -p image-filter` 后重建即恢复（实测清掉 11 GiB） |
| **dev 构建速度** | `Cargo.toml` 已加 `[profile.dev] opt-level = 2` + `[profile.dev.package."*"] opt-level = 3`：dev 下 AI 分析 **63.0s → 5.67s**（29 张）。首次或改 profile 后需重建全部依赖约 2–3 分钟，之后增量约 20s |
| **热重载** | 前端走 Vite HMR；**Rust 改动自动重编译并重启窗口**（编辑中途的编译错误会在日志里出现，属正常） |
| **版本号** | 发布需同步 **4 处**：`package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`src/components/settings-dialog.tsx`（旧文档只提了前三处） |
| **发布流程** | 推代码 → `git tag vX.Y.Z` + `git push origin vX.Y.Z` → GitHub Actions 构建安装包 → **人工建 Release** 才算发布 |
| **运行期数据** | 缓存 `%LOCALAPPDATA%\image-filter\{thumbnails_v2, preview_v4, full_v3}`；数据库 `%APPDATA%\com.imagefilter.app\image-filter.db` |
| **本地文档** | `HANDOFF.md` 是本地指针（`.gitignore`，不入库）；`PROJECT_LOG.md` 已并入并删除。本文件在 `docs/` 下，**已入库**，是唯一权威交接文档 |

---

## 2. 代码地图

### 后端（`src-tauri/`）

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/lib.rs` | 672 | 命令注册（48 个）、asset scope 启动放行缓存目录、Mica 玻璃、SQLite 初始化、图库服务命令接线 |
| `src/server/` | 10214 | 内嵌 axum 图库服务（mod 3991 / routes 2004 / media 1394 / network 930 / pairing 773 等；历史存量，Windows 单线下只维护不扩展） |
| `src/xmp.rs` | 1460 | XMP 边车手写解析：评分/色标逐字节不变式写入 |
| `src/scanner/images.rs` | 1392 | 三级解码（缩略图/预览/全图）+ 磁盘缓存 + JPEG 严格段解析 |
| `src/lightroom.rs` | 1007 | Lightroom 探测与启动（仅 Windows） |
| `src/importer.rs` | 1274 | 导入引擎：模板、MD5 双向校验、绝不覆盖、写历史 |
| `src/analyzer.rs` | 1231 | **清晰度/曝光/重复**三大指标 + 标定助手测试；`metrics_of` 单次归一化+luma |
| `src/mover.rs` | 698 | 手机端移动分类（半成功逐项返回；历史存量） |
| `src/scanner/browse.rs` | 423 | 浏览/扫描/计数（含环检测、**计数代次取消**、固定盘跳过；browse/scan 阻塞 I/O 走 `spawn_blocking`） |
| `src/db.rs` | 347 | SQLite：`import_history` / `import_rules` |
| `src/scanner/drives.rs` | 419 | 盘符枚举、卷标、IOCTL 弹出、`drives-changed` 事件驱动 |
| `src/win_wic.rs` | 173 | Windows WIC RAW 解码 + Shell 缩略图（1GB 尺寸上限） |
| `src/scanner/mod.rs` | 70 | 支持扩展名表与扫描类型 |
| `src/tinydng.rs` + `third_party/tinydng/bridge.cpp` | 65 + 137 | DNG 解码 FFI（**双侧**尺寸/位深/长度校验） |
| `src/scanner/exif.rs` `exif_common.rs` | 68 + 146 | EXIF 字段读取与 Orientation 收敛（`exif_common.rs` 在 `src/` 下，非 `scanner/`） |

**命令面**（`lib.rs` 的 `generate_handler!`，共 **48 个**）：窗口/系统 `allow_asset_dir` `set_glass_bg` `get_os_capabilities` `open_macos_privacy_settings`；数据库 `get_import_history` `count_import_history` `get_rules` `save_rule`；扫描 `detect_drives` `open_folder` `eject_drive` `browse_directory` `count_folders` `scan_directory` `get_exif` `get_thumbnail_path` `get_full_image` `get_preview_image` `batch_thumbnails`；导入/分析 `import_photos` `analyze_photos` `find_duplicates` `stop_analysis`；XMP `read_decisions` `write_decisions` `probe_xmp_target`；Lightroom `probe_lightroom` `send_to_lightroom` `force_close_lightroom` `is_dir_empty`；图库服务（历史存量）`get_server_status` `set_server_enabled` `get_server_network_hints` `rotate_server_token` `add_share` `remove_share` `get_server_pairing_qr` `set_server_read_only` `get_server_clients` `open_pairing_window` `close_pairing_window` `pairing_status` `approve_pairing` `deny_pairing` `forget_paired_device` `sync_status` `approve_sync` `deny_sync`

### 前端（`src/`）

| 文件 | 行数 | 职责 |
|---|---|---|
| `useScanner.ts` | 1495 | **唯一业务状态源**：设备/树/照片/勾选/星级/导入/分析/预加载开关；星级落盘统一走 `ratings-persist.ts` |
| `App.tsx` | 1675 | 三栏布局、右键菜单接线、快捷键、可见区预加载、Toast、`openFolder` 统一入口 |
| `viewer.tsx` | 1776 | 查看器：渐进加载状态机、clip-path 动画、缩放旋转拖拽、评分；百分比 ref 直写 |
| `components/` | 6058 | title-bar / photo-toolbar / import-bar / photo-card / exif-panel / folder-tree-item / settings-dialog（1803）/ help-* / pairing-dialog / sync-dialog / import-history-dialog / collapsible-bar / scroll-fade-zone / tip / ui/* 等 |
| `index.css` | 699 | Tailwind 4 + OKLCh token；浅色主题靠**反转 `--color-zinc-*` 变量**实现 |
| `i18n/` | 1310 | zh（643）/ en（630）/ index（37）；插值改为单括号 `{n}` |
| `contextmenu.tsx` `panel.tsx` | 73 + 200 | 自绘右键菜单（**全项目唯一用 Radix 处**）、左右浮窗（收展动画期关子树 blur） |
| `motion/spring.ts` `grid-keyboard.ts` `ratings-persist.ts` | 691 + 48 + 58 | 弹簧状态机（FrameRateMonitor 低帧降级防锁死）/ 网格键盘算术导航 / 星级防抖落盘 |

---

## 3. 数据流主线

```
插卡 → detect_drives(前端 5s 轮询) → 左栏设备列表（可移动优先）
点设备 → browse_directory(单层) → 建根 + 子文件夹；allow_asset_dir 放行
         └─ count_folders(子目录) 后台计数 → applyCounts()   ← 固定/网络盘跳过
点子文件夹 → loadFolder → scan_directory(非递归、不读 EXIF) → 照片网格
                        └─ batch_thumbnails(Channel 逐张回推) → thumbnails[源路径]
单击照片 → selectedPhoto + get_exif（按需富化该条）
双击照片 → PhotoViewer：缩略图铺底 → 内嵌JPEG → 全解码（三级替换）
勾选/Shift 范围选 → selectedPaths
导入 → import_photos(模板, Channel) → 检查中→复制中→完成/跳过/错误
AI 分析 → analyze_photos(串行+可中止) → find_duplicates(4 线程哈希)
```

---

## 4. 关键机制（改之前必须理解）

### 4.1 三级解码与缓存
| 级别 | 命令 | 实现 | 缓存目录 |
|---|---|---|---|
| 缩略图 | `get_thumbnail_path` / `batch_thumbnails` | **Windows Shell `IShellItemImageFactory`**（与资源管理器同源），失败才回落解码；JPEG 用 zune-jpeg | `thumbnails_v2`（键含 maxSize） |
| 预览 | `get_preview_image` | RAW：整文件读入后按段结构扫描 SOI/EOI 取**最大内嵌 JPEG**（16MB 前瞻）；非 RAW 直接返回原路径 | `preview_v4` |
| 全图 | `get_full_image` | ①内嵌预览 ≥3000px 直接用 ②WIC ③rawler 全解码（`catch_unwind`）④位深自适应兜底 | `full_v3`（**只认长边 ≥1500px**，否则删除重建） |

缓存键 = `hash(路径 + mtime秒)`。目录名里的 `v2/v3/v4` 就是缓存版本，**改缓存格式/校验逻辑时必须升版本**，否则坏条目会一直被复用。

**缓存写入是原子写**：一律 `tmp + rename`（`write_cache_atomic` / `save_jpeg_atomic`），**不要**直接 `fs::write` / `img.save` 目标路径。命中判断除了 `exists()` 还要过 `cache_is_complete_jpeg`（能解析尺寸 **且** 末尾两字节是 `FF D9`）—— 只看存在性会让崩溃/断电留下的半截 JPEG 被永久复用（查看器空白 + 分析器静默跳过），这正是当年升 `preview_v4` 的那次事故的根因，升版本只是清了症状。

**RAW 内嵌 JPEG 提取不用 mmap**：`extract_largest_preview_full` 走 `std::fs::read`，并且调用点在 `spawn_blocking` 里。别改回 `memmap2`：本应用的主场景是插卡读文件，映射期间拔卡会在访问失效页时直接 access violation（不是 panic，`catch_unwind` 拦不住，整个进程消失）。

**JPEG XL 压缩的 DNG 无法预览（已知缺口，2026-11 实测）**：Lightroom 14+ 的「HDR / 全景图」合成会把主图和**所有**预览子图存成 DNG 1.7 的 JPEG XL（`Compression = 52546`）。四条路全都不通：rawler(dnglab) 报 `Unsupported compression method: JPEGXL`；tinydng 只吃未压缩；WIC 本机返回 None；纯 Rust 的 `jxl-oxide`（含 pathscale 的 0.13.2 fork）虽然能解 tile，但输出是**常数灰度图**（实测每个 tile 均值都是 0.7281，三通道完全相同，色度没被重建）。

这类文件在查看器里只会得到一条明确提示（`is_jxl_dng` 读 IFD 最大子图的 Compression 判断），不再是含糊的「possibly corrupt image」。用户会以为文件坏了 —— 实际上 Lightroom 里一切正常。

**别指望「换个 JXL 库就行」**：真正的解法需要能解 DNG 内嵌 JXL tile 且正确处理其色度/XMP 元数据的解码器（libjxl 绑定或 Adobe DNG SDK），不是给 `jxl-oxide` 换个参数能解决的。

### 4.2 并发与线程模型（CPU 相关，改动前先读）
- 阻塞 I/O 一律走 `spawn_blocking`（导入、解码、分析、计数），不占 tokio worker。
- 批量缩略图：`JoinSet` + `Semaphore(4)`。
- RAW 全解码：全局 `Semaphore(1)` + `AtomicU64` 任务号（新请求让旧请求放弃）。
- `analyze_photos`：**串行** + `AtomicBool` 中止标志（每张检查一次）。
- `find_duplicates`：固定线程池**上限 4 线程**（此前裸 `par_iter` 占满 16 核，笔记本直接卡死）。
- `count_folders`：全局**代次** `COUNT_GENERATION`，新请求让旧遍历在**逐目录**检查中立即收手 → 同一时刻最多一个遍历在跑。
- 这套「原子代次/标志 + 逐项检查」是本项目处理"用户连续操作要取消旧任务"的统一模式，新增长任务请沿用。

### 4.3 查看器状态机（`viewer.tsx`，**别顺手简化**）
四条加载分支，每条都是修视觉 bug 换来的：进入/退出 clip-path 动画（30ms / 250ms）；首次加载（缩略图→预览→**600ms debounce** 全解码，切换时**故意不清空 `src`** 避免黑帧）；快速连切（`<500ms` 判 rapid，预览 **120ms debounce**）；邻居预取（±1 张，250ms debounce，命中 `loadedSrcRef` 即秒显）。
另有「列表收缩重锚」：按 `anchorPathRef` 记住正在看的照片，被星级筛选移出列表时**关闭查看器**而不是跳成另一张。

### 4.4 导入契约（数据安全，不许绕过）
目标已存在 → 双端 MD5：相同则 `skipped`（不计数），不同则生成 `_1/_2/...` 唯一名；复制后**再验一次** MD5；`is_safe_relative` 要求路径全为 `Normal` 组件（防逃逸）；成功后写 `import_history`。**绝不静默覆盖。**

### 4.5 两个分析指标（阈值有标定依据，改前先看注释）
- **清晰度**：归一化到 1024 长边 → 8×8 分块 → 取**最大块**拉普拉斯方差，`< BLUR_THRESHOLD = 75` 判模糊。理由：全图方差会被虚化背景拉低（大光圈人像误报）。标定：28 张真实照片最小 122.4 / σ=6 软化最大 57.6（分离度 2.12×）→ 误报 0/28。
- **重复**：`image_hasher` 的 `DoubleGradient` + 16×16 = **256 位**，位级 Hamming 距离 ≤ `DUPLICATE_MAX_DISTANCE = 5`（约 98% 相似）才归组。标定：不同源误判 4/371（1.1%），真正不同的场景全 >46 位。想更宽松（把同场景连拍也归组）调到 8~10。
- 曝光：`>250` 占比 >15% 过曝、`<5` 占比 >30% 欠曝。
- 连拍组内"最佳" = `(曝光是否正常, 清晰度)` 字典序最大。

### 4.6 安全模型
asset 协议 scope **收紧为空**（`tauri.conf.json`），启动只放行缓存目录，用户浏览到的路径由前端调 `allow_asset_dir` **按需放行**；CSP 必须含 `img-src ... asset: http://asset.localhost`；capabilities 无 shell 权限；FFI 边界（tinydng Rust+C++ 双侧、WIC 1GB）不可删。图库服务批量端点（`decisions` 读写、`move`）单次数组上限 `MAX_BATCH_ITEMS = 5000`，超限整批 `badRequest`（防无界长任务，见 `server/routes.rs`）。

### 4.7 前端持久化 key
`imagefilter-theme`（深/浅，index.html 有防闪脚本）、`-lang`、`-glass`、`-glass-opacity`、`-background-opacity`、`-preload-full`、`-ratings`（星级，JSON）、`-cols`（网格列数）。星级写盘统一走 `src/ratings-persist.ts`（防抖 300ms + 关窗 `flush` + 失败 toast），key 常量 `RATINGS_STORAGE_KEY`；调用点别直接 `localStorage.setItem`，否则又回到「配额满静默丢星级」。

### 4.8 图库服务与 Android（1.2 新增）

- 桌面端内嵌 axum 服务，**默认关闭**，只监听局域网；入口在「设置 → 图库服务」。
- 路由：`ping` / `shares` / `drives` / `browse` / `scan` / `thumb` / `preview` /
  `decisions` / `move` / `clients`，外加配对请求与状态。
- 鉴权：全路由 Bearer fail-closed；路径必须过共享根白名单 `ensure_within`；
  错误统一 `{ code }`；服务命令失败一律 `Err(String)`，不许 panic。
- Android：Compose 客户端，扫码/手输配对 → 目录树 → 网格 → 查看器/滑卡 →
  决策回写；失败进「待重试」。
- 刻意不做：删除、手机新建文件夹、隧道 / 公网、TLS。
- 细节见 [安卓设计规格](superpowers/specs/2026-10-06-imagefilter-android-design.md)
  与项目日志 §十一–§十四。

---

## 5. 必守的坑（不要"顺手简化"）

1. **viewer 的加载状态机四条分支**——删任何一条都会回归黑屏/卡顿。
2. **`full_v3` 只接受长边 ≥1500px**；缓存键含 mtime；**改格式必须升缓存目录版本**。
3. **RAW 解码顺序**：内嵌 JPEG → WIC → rawler；DNG 走独立路径（rawler `raw_to_srgb` → tinydng → WIC）并有 `Semaphore(1)` + 任务号防堆积。
4. **tinydng FFI 双侧校验**（Rust 与 C++ 各自 20000 维 / 512MB / spp≤8 / 数据长度）；`CreateFileW` 弹出序列需要 `Win32_Security` feature。
5. **asset scope 不要改回 `["**"]`**；CSP 不要开 `dangerousDisableAssetCspModification`。
6. **tooltip 用 `.tooltip-wrap`**（`index.css` 的 `@layer components`，为覆盖 Tailwind `absolute` 而存在）。
7. **`App.tsx` 快捷键 effect 的依赖必须含 `viewerIndex`，且 `viewerIndex` 的 `useState` 必须声明在该 effect 之前**——依赖数组在渲染时急切求值，声明在后会 TDZ 崩溃（tsc 会报 TS2448）。
8. **`jpeg_dimensions` 必须严格按段长度遍历**：宽松的"扫到 0xFF 就当段头"会在垃圾字节里撞出假 SOF，把坏数据当合法预览缓存（查看器空白 + 分析器静默跳过）。
9. **固定/网络盘不做递归计数**（`is_bulk_volume`）——否则点一下设备就是整盘遍历（实测 C:\Users 单次 18.5s）。注意 `inspect_path` 底层 `GetDriveTypeW` **只认卷根**，必须先 `ancestors()` 归到卷根。
10. **视频双击不打开查看器**；EXIF 方向统一在 Rust 侧物理校正，非 RAW 另加 CSS `image-orientation: from-image`。
11. **缩略图优先走 Shell**，失败才回落到解码；批量并发 4。
12. **导入绝不静默覆盖**（见 §4.4）。
13. **主题 key 统一 `imagefilter-theme`**，默认深色。
14. **可见区预加载**用 `IntersectionObserver` + 版本号取消，设置项即时生效无需重启。
15. **`.workbuddy/` 与 `.scratch/` 一律不入库**（已在 `.gitignore`）。`.workbuddy/` 是本机 Agent 工作区——会话记忆（`.workbuddy/memory/*.md`）、临时产物、工具缓存都在里面；`.scratch/` 是临时脚本与截图区。`git add -A` / `git add .` 之前先 `git status` 扫一眼，别把它们带进提交：记忆文件里会写本机绝对路径、设备名、构建命令，进了公开仓库等于把本机环境摊开。这两个目录**也不要删**（删了丢的是跨会话上下文），正确做法是让它们在本地长期存在、但永不被跟踪。

---

## 6. 已知问题与优化建议（2026-12-26 逐项复核）

> **时点说明**：本清单原写于 v1.0.1；2026-12-26 对照 v1.3.1（`185614a`）
> 代码逐项复核，结论分**已修 / 部分已修 / 仍开 / 范围外**四类，证据写在
> 每行内；2026-12-27 又按审查批（`91f35a2`）复核了 P1-2（前端测试基建）
> 与 P2-10（死代码清理）。Windows 单线范围下，macOS / Android 相关项不再追踪。

### P1 — 影响体验或有数据风险
| # | 问题 | 结论（2026-12-26 复核） | 证据 / 建议 |
|---|---|---|---|
| 1 | **EXIF 读取对大文件是"全量进内存"** | **仍开** | `exif_common::open_exif` 仍是 `BufReader` + `read_from_container`，无文件头截断、无按路径缓存；`importer.rs:180/191` 模板变量仍两次 `first_text_field` 各读一遍。建议不变：只读文件头，或按路径缓存一次结果、导入时复用 |
| 2 | **前端测试基建** | **已修** | 已有 vitest 5（`package.json` 的 `"test": "vitest run"` + `vitest.config.ts`）与 `src/__tests__/` 26 个测试文件（截至 `91f35a2`）；2026-12-27 审查批又补 `grid-keyboard` / `ratings-persist` / `spring` 纯函数测试。仍缺 viewer 状态机等组件级交互测试（纯函数已覆盖，组件级未覆盖） |
| 3 | **`IOCTL_STORAGE_MEDIA_REMOVAL` 未真正生效** | **已修（待真机验证）** | 2026-12-27：`eject_drive` 已按 MSDN 传 `PREVENT_MEDIA_REMOVAL{FALSE}` 结构体，另加锁卷重试、失败解锁、`FILE_SHARE_DELETE`、导入中禁止弹出；同时插卡改事件驱动（`RegisterDeviceNotification` → `drives-changed`），轮询降为 30 秒兜底 |
| 4 | **macOS 整条链未验证** | **范围外** | 2026-12-26 起 Windows 单线开发，macOS 不再测试、不再新增内容；此项关闭追踪，历史记录保留 |

### P2 — 质量与一致性
| # | 问题 | 结论（2026-12-26 复核） | 证据 / 建议 |
|---|---|---|---|
| 5 | 跳过被计入失败数、`{seq}` 跳号 | **已修** | `importer.rs` 的 `ImportSummary` 不变式 `imported + skipped + failed == 输入张数`（含 renamed 子集），`seq_for(index)` 按输入顺序位次编号、跳过/失败不影响后续编号，均有单测（`seq_follows_input_order_even_when_middle_is_skipped` 等）；前端 `useScanner` 直接用后端 summary，不再自己算 |
| 6 | `detect_drives` 每 5s 轮询 + `handlePhotoClick` 依赖使双层 memo 在点击时失效 | **已修**（轮询保留） | `useScanner::detectDrives` 比较后再 `setDrives`（无变化返回 prev）；`lastClicked` 已改 `lastClickedRef`（注释明引本条）。5s 轮询本身保留，代价已消除 |
| 7 | `App.tsx` 预加载里有一处死取消逻辑（`setTimeout` 回调内 return 清理函数，返回值被丢弃） | **仍开** | `App.tsx` 预加载 effect 中 `setTimeout` 回调末尾仍有 `return () => { cancelled = true; }`，返回值被丢弃；真正生效的是版本号比较。建议不变：删掉以免误导 |
| 8 | 无缩略图的 RAW 在 EXIF 面板显示空白 | **仍开** | `App.tsx` 的 `previewSrc` 无缩略图时仍直接 `convertFileSrc(selectedPhoto.path)`，未回落 `get_preview_image`。建议不变 |
| 9 | 计数对**可移动卡**仍是 O(所有目录)，且每目录一次 `canonicalize` | **仍开** | `browse.rs::count_photos_recursive_inner` 每目录仍无条件 `canonicalize` 入 visited。建议不变：环检测只在 `is_symlink()` 时做 `canonicalize`（保留 depth 上限兜底） |
| 10 | 一致性清理 | **部分已修** | 已修：`ui/input` 已被 `settings-dialog.tsx` 引用；`photo-card.tsx` 不再内联 `AnalysisResult`（类型收敛到 `types.ts`，`useScanner` 引用之）；设置页版本号改为构建期注入 `__APP_VERSION__`；另清理了 raw_preview `PreviewSource`、lightroom `detail_of`、前端 `pickFolderForLightroom`、applog `logged_timed_sync` 等死代码（2026-12-27 审查批）。仍开：`ui/badge` / `ui/separator` 仍零引用；`components.json` 仍写 `lucide` 与 `@react-bits`；版本号仍硬编码于 `package.json` / `tauri.conf.json` / `Cargo.toml`（+ 历史存量的 `android/version.properties`）共 4 处；`index.html` 仍固定 `lang="zh-CN"`；`App.tsx` 打开所在位置仍用只适用 Windows 的路径正则（Windows 单线下可接受，保留记录） |
| 11 | CSP 未显式声明 `object-src` / `base-uri` / `form-action` | **仍开** | `tauri.conf.json` 的 CSP 仍无此三项。建议不变：显式补上更稳妥 |
| 12 | 某些读卡器会把 SD 卡报成 `fixed` → 该卡失去文件夹计数 | **仍开**（未实际遇到） | `browse.rs::is_bulk_volume` 仍只排除 `fixed`/`remote`。建议不变：若实际遇到，改成"体积/深度预算"而非按卷类型排除 |

### 未验证的假设（别当真）
- CR3(ISOBMFF) / RAF 能否取到 EXIF —— `scanner/mod.rs` 的 `SUPPORTED_EXTENSIONS` 含 `cr3` / `raf`，代码路径存在；仓库内无真实样本验证记录，**仍未验证**。
- 模糊阈值 75 与重复阈值 5 都是在 **28 张真实照片**上标定的，样本偏小 —— `analyzer.rs` 中 `BLUR_THRESHOLD = 75.0` / `DUPLICATE_MAX_DISTANCE = 5` 未变，**仍未用更大样本复核**；真实 RAW 大批量使用时建议复核（改常量即可，注释里写了标定方法）。

### 复核附注（2026-12-26 Linux 实测）
- `cargo test --lib`：202 通过 + 4 忽略（1 条并发时序用例在全量编译高负载下超时，单独重跑通过）。
- `cargo test --test server_contract`：60 通过 + 1 失败。失败用例
  `decisions_skip_a_write_when_nothing_changed` 假设只读边车写不进去；
  Linux 上 rename 可替换只读文件（目录可写即可），该前提不成立。
  这是测试的 Windows 语义假设，不是产品代码缺陷；Windows 上跑应为全绿
  （未在本次复核中实测）。

---

## 7. 本轮会话已修复（4 个提交，已推送）

| 提交 | 内容 |
|---|---|
| `b47b055` | 星级双写、查看器崩溃/跳图、导入模板层级被压平、tinydng 泄漏、浅色主题文字色；同时补上 Rust 单测基建 |
| `ae0a453` | 模糊指标重做（分块最大 + 真实照片重标定）、重复检测换 `image_hasher`（256bit Hamming）、AI 分析 CPU 大降、`jpeg_dimensions` 严格化 + 预览缓存升 v4 |
| `a4f6991` | 连续切换设备导致整盘遍历 / CPU 打满：计数代次取消、固定盘跳过、前端代次守卫 |
| `8ec4eaf` | 新增本交接文档（并把过期的 `HANDOFF.md` / `PROJECT_LOG.md` 改为指针） |

单测分布（**67 活跃 + 3 忽略 = 70 个**，2026-10-07 实测）：`xmp` 23 / `importer` 15 / `analyzer` 13（其中 3 个忽略 → 10 活跃）/ `lightroom` 8 / `scanner::browse` 4 / `db` 3 / `scanner::images` 3 / `lib`（Mica 边界）1。忽略的 3 个都在 `analyzer`，即 §8 的标定助手。
> 本节原先写的"26 活跃"与 §9.1 原先写的"66 活跃"**都已被实测取代**：两者是不同会话留下的，且前者连分母都不对（漏了 `xmp`/`lightroom`/`db` 三块）。以本行与 §8 的基线为准。

关键数字（都可复现，方法见 §8）：

| 指标 | 修复前 | 修复后 |
|---|---|---|
| AI 分析 29 张（dev） | 63.0 s | **5.67 s** |
| AI 分析 29 张（release） | 2.17 s | 2.17 s（基准） |
| 真实照片被误判模糊 | **25/28** | **0/28** |
| 不同照片被误判重复 | 15/371 对 ≥0.85 | 4/371 对（1.1%） |
| 切换设备峰值 CPU | **506% 单核（≈5 核）** | 固定盘不再触发遍历；同一时刻最多一个遍历 |

**修复过程中被新测试抓出的真 bug**（说明测试的价值）：`is_bulk_volume` 第一版把子目录路径直接喂给 `inspect_path`，而 `GetDriveTypeW` 只认卷根 → 守卫**永远不生效**；`build_dest_path` 首版把文件夹模板的 `/` 也清洗成 `_` → 多级目录被压平。

---

## 8. 验证与工具

> 基线(2026-12-26)：`cargo test --lib` 202 通过 + 4 忽略；`server_contract` 61 条（Linux 上 1 条只读语义用例不成立，见 §6 复核附注）—— 改动后必须与此一致。旧基线（2026-10-07，67 活跃 + 3 忽略）为历史记录。

```bash
cd src-tauri
cargo test --lib          # 202 通过 + 4 忽略（2026-12-26 基线）
cargo check --lib         # 只应有一个既存警告：importer.rs:331 的 copy_one is never used（仅测试调用，生产走 copy_one_reporting）
cargo test --release --lib bench_analyze_cache -- --ignored --nocapture   # 生产构建下的分析耗时
```

**3 个 `#[ignore]` 标定助手**（样本取自应用自身缓存，不碰原始照片库；新会话可直接复用）：

| 助手 | 用途 | 运行方式 |
|---|---|---|
| `bench_analyze_cache` | 真实样张在新指标下的分布 + 单张分析耗时 | `cargo test --lib bench_analyze_cache -- --ignored --nocapture` |
| `calibrate_duplicate_thresholds` | 感知哈希 Hamming 距离分布 + 阈值扫描（正/负样本） | `cargo test --lib calibrate_duplicate_thresholds -- --ignored --nocapture` |
| `bench_count_folder` | 目录递归计数耗时（评估"点设备=整盘遍历"的成本） | `$env:IMAGEFILTER_COUNT_PATHS="C:\Users;C:\Program Files"; cargo test --lib bench_count_folder -- --ignored --nocapture` |

**实测数据（供后续调参对照）**
- 分析耗时：debug（旧 profile）平均 2173 ms/张 → dev 新 profile 195 ms/张 → release 74.7 ms/张。
- 目录递归计数：`C:\Windows\System32` 0.46s / `C:\Program Files` 3.12s / `C:\Users` 18.47s。
- 清晰度分布（28 张真实照片）：最小 125.9 / p10 156.7 / 中位 411.2 / 最大 2015.9；σ=6 软化后 ≤57.6。
- 重复距离（256bit DoubleGradient）：同源 preview/full 2/4/6/9/10/14/24；不同源最小 4/4/5/5/7/8/9…，**真正不同的场景全部 >46**。

---

## 9. 发版计划（历史：v1.1.0）

> **历史章节**：这是 v1.1.0 的发版计划；后续版本见
> [更新说明](ImageFilter-更新说明.md) 与项目日志 §五。
>
> **本节已随 Phase 1–7 更新**。原计划里的 `v1.0.2`（那批模糊/重复/CPU 修复）与后续的 Phase 1–6（自动前进、撤销、1:1、颜色标签与三维筛选、XMP 边车、导入历史/命名方案/导入统计）、Phase 7（Lightroom 衔接）**合并为一次 `v1.1.0`** 发布。
> 版本号已改为 `1.1.0`（4 处），见 [ImageFilter-Phase7-Lightroom衔接.md](ImageFilter-Phase7-Lightroom衔接.md) 与 [功能实施方案（归档）](archive/ImageFilter-功能实施方案.md)。

### 9.1 发布前检查
- [x] `cargo test --lib`（67 活跃 + 3 忽略）与 `npx tsc --noEmit` / `npx vite build` 全绿；i18n zh/en 各 273 叶子 key 对齐
- [x] Phase 7 的完整链路已由使用者在真机验证（导入 → 打开 LrC 导入页 → 页面只含本批）
- [ ] 在真实 SD 卡上跑一遍核心路径：浏览 → 缩略图 → 查看器（含**连续快速切换**）→ 星级筛选 → AI 分析 → 导入（校验归档层级与"跳过/改名"行为）
- [ ] 复核两个阈值（见 §6 "未验证的假设"）：`BLUR_THRESHOLD = 75`、`DUPLICATE_MAX_DISTANCE = 5` 在更大样本上是否仍合适
- [ ] macOS 全链仍未实机验证 —— README 里保留"缺乏构建环境"的提示，别在 Release notes 里声称已支持
- **Phase 7 只在 Windows 生效**：`lightroom.rs` 的所有 Windows 专属代码都在 `cfg(target_os = "windows")` 内，非 Windows 平台 `probe_lightroom` 直接返回"未找到"，功能入口自动隐藏。macOS 上"用 `open -a` 打开 LrC"未实现、也未验证。

### 9.2 改版本号（**必须 3 处 + 安卓 1 处**，只改一处会导致界面/安装包/包管理器版本不一致）

| 文件 | 字段 |
|---|---|
| `package.json` | `version` |
| `src-tauri/tauri.conf.json` | `version` |
| `src-tauri/Cargo.toml` | `[package] version`（`Cargo.lock` 随构建自动更新） |
| `android/version.properties` | `versionName`（必须与上面三处**完全一致**，`versionCode` 每次 +1） |

设置里的版本号**不再是硬编码**：`vite.config.ts` 用 `define` 把 `package.json` 的 `version` 注入成
`__APP_VERSION__`，关于对话框直接读它；真机显示的是 `getVersion()`。所以不用再去改
`settings-dialog.tsx`（旧文档写的第 4 处已作废）。安卓的 `verifyReleaseVersion` 会在 release 构建前
校验 `versionName` 与桌面端一致，不一致直接失败。

### 9.3 打 tag 并推送

```bash
git tag v1.1.0
git push origin master
git push origin v1.1.0
```

### 9.4 产物与正式发布
- 安装包由 `.github/workflows/build.yml` 在 tag 推送后构建：**Windows（NSIS `setup.exe` + MSI）与 macOS（universal）两平台并行**
- 该工作流用 `tauri-action` **自动创建 draft release 并上传安装包**（`releaseDraft: true`）
- **仍需人工到 GitHub 把那份 draft 点成 Publish** 才算正式发布 —— 只推 tag 只会得到一份草稿
- Release notes 建议说明：`preview_v3 → v4` 的缓存升级会在**首次浏览 RAW 时重建预览缓存**，属预期行为

### 9.5 本次发布应包含的用户可见变化

**v1.0.1 → 现在（原 v1.0.2 那批修复）：**
- 大光圈虚化背景的照片**不再被误标"模糊"**
- 连拍"最佳"改为兼顾曝光（不再选过曝/欠曝的那张）
- 重复标记显著收敛（只归"几乎同一张"）
- AI 分析 CPU 占用大幅下降（dev 下 29 张 **63s → 5.7s**）
- 连续切换设备不再触发整盘遍历 / CPU 打满
- 修复：查看器内评分会误改另一张照片、星级筛选下查看器崩溃或跳图、导入的文件夹层级被压平、浅色主题基础文字色、某类 RAW 预览空白且分析被静默跳过

**v1.1.0 新增（Phase 1–6）：**
- 评分后**自动前进**（打完分不用再按方向键）
- `Ctrl+Z` / `Ctrl+Shift+Z` **撤销/重做**（评分与勾选）
- 查看器 **`Z` 切 1:1 实际像素**（以鼠标位置为锚点）
- **颜色标签**（`Ctrl+1`–`Ctrl+5`，修饰键可换 Ctrl/Alt）+ **星级/标签/分析三维叠加筛选**
- **评分与色标写入 `.xmp` 边车**（三档开关，缺省"询问"），导入时连同边车一起复制
- **导入历史**界面、**命名方案预设**、导入结果区分"成功/改名/跳过/失败"、`{seq}` 按输入顺序编号

**v1.1.0 新增（Phase 7 · 仅 Windows）：**
- 导入栏「**导入到 LrC**」：先把选中的照片导入目标文件夹，再打开 Lightroom 的导入页面，**页面上只有这一批**
  （目标文件夹非空时自动建 `ImageFilter_YYYYMMDD_HHmm` 子文件夹，避免 LrC 列出整个目录）
- 自动定位 Lightroom 安装位置（`.lrcat` 文件关联优先 —— 装在非标准目录时这是唯一能命中的方式）
- Lightroom 已在运行时**不静默失败**：弹框让你选"关掉后重试"或"强制关闭并继续"（Adobe 会忽略已运行实例收到的路径参数）

---

## 10. 文档索引

| 文档 | 用途 |
|---|---|
| **本文件** | 当前状态、机制、必守坑位、未修问题、验证工具、发版计划 —— 现状只写这一处 |
| [文档索引](README.md) | 所有文档、归档与 SDD 的唯一入口 |
| [更新说明](ImageFilter-更新说明.md) | 1.1.0 起的版本变更与安装说明 |
| [项目日志](ImageFilter-项目日志.md) | 时间线、事故簿、决策（历史；规则以本文件为准） |
| [待决清单](ImageFilter-待决清单.md) | 待决定 / 待动手 / 未处理风险 |
| [安卓发版与签名](ImageFilter-安卓发版与签名.md) | 安卓构建、签名、CI、版本号 |
| [Lightroom 衔接](ImageFilter-Phase7-Lightroom衔接.md) | Phase 7 的深度说明与历史决策 |
| [archive/](archive/) | 历史走查与 Phase 1–6 方案；**不要据此改代码** |
| [docs/superpowers/](superpowers/README.md) | SDD 规范、specs / plans 索引；执行台账在 `.superpowers/sdd/`（本地、gitignored） |
| [README.md](../README.md) / [README.en.md](../README.en.md) | 对外介绍、安装与快捷键 |
| `HANDOFF.md`（本地指针） | 指向本文件；`PROJECT_LOG.md` 已并入，不再维护 |
