// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Right, ScanCode, Setting, Platte, FolderOpen, ImportAndExport, Phone, Info, Help } from "@icon-park/react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
// 取个别名: 同一个文件里 ServerPanel 的 `open` prop(对话框开着没有)会把它遮住。
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from "@/components/ui/dialog";
import { Toggle } from "@/components/ui/toggle";
import { Button } from "@/components/ui/button";
import { DialogAction } from "@/components/ui/dialog-action";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Slider } from "@/components/ui/slider";
import { Collapse } from "./collapse";
import { SETTINGS_CATEGORIES, type SettingsCategoryId } from "./settings-categories";
import { SETTINGS_CLOSE_RESERVE_PX } from "./settings-layout";
import { HelpGuide } from "./help-content";
import { animateSpring, MOTION_TUNING, type SpringHandle } from "../motion/spring";
import {
  approvePairing,
  closePairingWindow,
  denyPairing,
  forgetPairedDevice,
  formatCountdown,
  onPairingChanged,
  onPairingRequest,
  openPairingWindow,
  pairingStatus,
  type PairingStatus,
} from "../lib/pairing";
import type { Lang } from "../i18n";
import type { ThemePref } from "../theme";
import { xmpErrKey, type XmpMode, type XmpStatus } from "../xmp";
import type { LrcSendMode } from "../lightroom";
import { PRIVACY_POLICY_EN, PRIVACY_POLICY_ZH } from "../privacy-policy";
import { readPerfTier, writePerfTier, type PerfTier } from "../perf-settings";
import {
  applyAccessibility, exportBackup, importBackup, keyConflict, readHighContrast,
  readImportTemplate, readKeymap, readOpenLrAfterImport, readReduceMotion,
  readRenameStrategy, writeHighContrast, writeImportTemplate,
  writeKeymap, writeOpenLrAfterImport, writeReduceMotion, writeRenameStrategy,
  type KeyAction, type RenameStrategy,
} from "../app-settings";
import { checkForUpdate, type UpdateDetail, type UpdateState } from "../updater";
import { checkAutoUpdate, installUpdate, type Update } from "../auto-update";
import type { LightroomProbe } from "../types";
import { logError, describeError } from "../frontend-log";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: ThemePref;
  onThemeChange: (t: ThemePref) => void;
  lang: Lang;
  onLangChange: (l: Lang) => void;
  preloadFull: boolean;
  onTogglePreloadFull: () => void;
  autoAdvance: boolean;
  onToggleAutoAdvance: () => void;
  /** 左侧目录树是否显示子文件夹/照片/视频数量。只影响显示。 */
  showCounts: boolean;
  onToggleShowCounts: () => void;
  /** 缩略图显示: fit = 完整构图(默认), fill = 填满方形格子 */
  gridFit: "fit" | "fill";
  onGridFitChange: (v: "fit" | "fill") => void;
  /** Phase 5: XMP 边车三档开关 + 常驻状态行(见 docs §5.2/§5.3) */
  xmpMode: XmpMode;
  onXmpModeChange: (m: XmpMode) => void;
  xmpStatus: XmpStatus | null;
  /** Phase 7: Lightroom 衔接(探测结果 / 发送模式 / 重新检测) */
  lrcProbe: LightroomProbe | null;
  lrcMode: LrcSendMode;
  onLrcModeChange: (m: LrcSendMode) => void;
  onReprobeLightroom: () => void;
  transparentBg: boolean;
  onToggleTransparentBg: () => void;
  /** 系统不支持 Mica(Win10)时为真 */
  micaUnsupported: boolean;
  /** 来自 Rust `get_os_capabilities` 的 platform: macOS 上要隐藏不支持的功能 */
  platform: string;
  glassOpacity: number;
  onGlassOpacityChange: (v: number) => void;
  backgroundOpacity: number;
  onBackgroundOpacityChange: (v: number) => void;
  /** 外部请求定位到某分类(?/F1 → 使用说明); nonce 变化即跳转 */
  requestedCategory?: { id: SettingsCategoryId; nonce: number } | null;
}

/**
 * 图库服务(手机端)的状态快照 —— 与 `src-tauri/src/server/mod.rs` 的 `ServerStatus` 一一对应
 * (serde camelCase)。
 *
 * `enabled` 与 `running` 是**两件事**, 面板必须同时显示:
 *   · `enabled` = 用户的选择, 而且永远是"盘上此刻真正写着的那一份"(决定下次开机要不要拉起);
 *   · `running` = 此刻**真的**有 socket 在监听(端口被别的软件占着时它是 false);
 *   · `lastError` = 启动那一步失败的理由 —— 后端刻意**不**把开关回滚(Task 8), 所以
 *     "你要它开、它没在跑"是合法状态, 而界面必须把理由摆出来, 否则用户只会以为没点中。
 */
interface ServerStatus {
  running: boolean;
  port: number;
  url: string;
  token: string;
  shares: string[];
  enabled: boolean;
  lastError: string | null;
  /**
   * M4′ Task 2: 用户在"当前网络是公用"那条警告下**显式确认过**的时刻(unix 秒)。
   * `null` = 本次运行还没确认过。它只活在**本次运行**里 —— 重启后回到 null, 于是下次开机
   * 在公用网络上还会再拦一次(确认是一次动作, 不是永久豁免)。
   */
  publicAckAt: number | null;
  /**
   * M4′ Task 3: **只读模式**。`true` = 手机那边所有写操作都被服务端拒掉(403 `forbiddenPath`),
   * 读操作照旧。这一份是**盘上那一份**在内存里的镜像(`server::ServerStatus.read_only`),
   * 面板的开关状态只由它说了算 —— 前端不自己猜"点了应该开了吧"。
   */
  readOnly: boolean;
}

/**
 * 配对二维码(`server::PairingQr`, serde camelCase)—— M4′ Task 1。
 *
 * `svg` 是**后端自己生成**的 `<svg …>` 源码(`qrcode` crate), 不是任何外部输入,
 * 所以直接 `dangerouslySetInnerHTML` 塞进 DOM 是安全的(也是选 SVG 的理由: 不必引 JS
 * 二维码库, 也不必为一张 PNG 去放宽 asset scope)。
 *
 * `payload` 是二维码里装的那段 JSON —— 面板**不用**它(地址与配对码本来就都显示在下面),
 * 它存在只是为了"二维码里到底装了什么"这件事在协议层可被断言。
 */
interface PairingQr {
  svg: string;
  url: string;
  payload: string;
}

/**
 * 本机"手机可能能用的地址"快照 —— 与 `src-tauri/src/server/network.rs` 的 `NetHints`
 * 一一对应(serde camelCase)。
 *
 * `lan` 只包含**私有网段**地址(公网地址只在 `publicIpv4` 里, 只用于警告); `profile` 是
 * Windows 的网络类别; `firewallHint` 是一个**机器码**, 不是文案 —— 文案按当前语言在这里查表
 * (见下面 `FIREWALL_HINT_ALLOW_PRIVATE`)。
 */
interface NetHints {
  lan: { address: string; interface: string }[];
  publicIpv4: string[];
  profile: "private" | "public" | "unknown";
  firewallHint: string;
}

/**
 * 后端唯一会发的防火墙提示码(`network.rs` 的 `FIREWALL_HINT_ALLOW_INBOUND_PRIVATE`)。
 * 不认识的码落到 `server.firewallHintGeneric` —— 后端加档时面板不会变成空白。
 */
const FIREWALL_HINT_ALLOW_PRIVATE = "allowInboundPrivateProfile";

/**
 * 后端**网络防护的拒绝理由**里必定出现的一句(`network.rs::GUARD_REFUSAL_MARKER`)。
 *
 * 面板只有在探测快照拿不到(`hints === null`)时才用它: 那时 `profile` 无从得知, 但
 * `lastError` 里装着后端那句拒绝 —— 认出来就必须把二次确认入口摆出来(minor ④), 否则后端会拒、
 * 面板却没有按钮, 用户手上那个开关变成"点了就弹一句拒绝、怎么都开不起来"。
 *
 * 耦合方向是**单向可查的**: Rust 侧有一条测试钉住"两句拒绝理由都含这个标记"(改文案会红),
 * 所以这里不会因为后端改了句子而悄悄失效。
 */
const GUARD_REFUSAL_MARKER = "确认要在";

/**
 * 设置里的「图库服务」面板(Phase 8)。**全部长在设置对话框里** —— 不新增窗口、不动布局。
 *
 * 它只做四件事, 每件都对着一个用户真的会问的问题:
 *   ① 现在到底是开是关、**有没有真的在监听**(开 ≠ 在跑, 这两件事分开显示);
 *   ② 配对码: 看得见、能复制、能轮换(轮换两段确认 —— 它会让所有手机重新配对);
 *   ③ 共享目录的增删(空 = 服务对所有路径回"无权限", 这是有意的安全默认, 面板要说清);
 *   ④ 起不来时给出**可行动**的理由 + 一张排查清单;
 *   ⑤ M4′ Task 2: 手机该填哪个地址(私有地址 + 网卡名, 一键复制)、**防火墙**怎么放行、
 *      "当前网络是公用"时的**警告 + 二次确认入口**、检测到非局域网地址时的警告。
 *   ⑥ 2026-10-25 mDNS 配对: 配对窗口(5 分钟倒计时)、待确认请求(允许/拒绝)、已连接设备
 *      (移除)。扫码 / 地址 / 配对码整体收进「高级 / 手动配对」折叠区 —— 层级变了,
 *      但行为与每一句诚实文案都原样保留(它们仍是配对窗口用不了时的退路)。
 *
 * 纪律: 状态永远以后端为准(`get_server_status`) —— 每次动作之后再读一次, 面板开着时每 4 秒
 * 再读一次。前端**不**自己猜"应该开着了吧": `enabled`/`running`/`lastError` 三个字段合起来
 * 才是真相, 而真相只有 `server::status_of_state` 说得清。
 *
 * **本面板不提供任何公网暴露 / 端口转发 / 隧道入口**(规格 §4.3 明确不做): 检测到不是局域网的
 * 地址时**只警告** —— 不做成一键, 也不给引导。
 */
function ServerPanel({ open }: { open: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<ServerStatus | null>(null);
  /** 本机探测快照(私有地址 / 网络类别 / 防火墙码)。`null` = 没读到 → 那两块整个不渲染。 */
  const [hints, setHints] = useState<NetHints | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** 至少成功读到过一次状态 —— 决定一条失败信息该说"读不到状态"还是"这个操作失败了"。 */
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  /** 刚从地址列表里复制走的那一条(按钮高亮 1.5 秒), 与配对码那个 `copied` 分开。 */
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [draftPath, setDraftPath] = useState("");
  const [showTips, setShowTips] = useState(false);
  /** 配对二维码(M4′ Task 1)。`null` = 这次没有二维码; `qrKnown` 才区分"没有"与"还没问到"。 */
  const [qr, setQr] = useState<PairingQr | null>(null);
  /**
   * 是否**问过**一次二维码(`get_server_pairing_qr` 回来了)。为什么需要一个单独的布尔:
   * 后端在"没有私有地址"或"还没有配对码"时回的就是 `null` —— 与"这次 IPC 没成功"是两件事。
   * 少了它, 一次失败的调用会被面板说成"还没有配对码", 那就成了一句假话。
   */
  const [qrKnown, setQrKnown] = useState(false);
  /**
   * mDNS 配对状态(计划 2026-10-25 §0.3, 契约见 `src/lib/pairing.ts`)。
   * `null` = 还没读到(或后端还没实现) —— 那时**不**画"窗口已关闭", 因为"读不到"不是"关着"。
   */
  const [pair, setPair] = useState<PairingStatus | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  /** 「高级 / 手动配对」折叠区。默认收起: 扫码与手输是退路, 不是主路径(计划 Task B3)。 */
  const [showAdvanced, setShowAdvanced] = useState(false);
  /** 二维码默认收起：手动配置里先给一个醒目按钮，点开才显示。 */
  const [showQr, setShowQr] = useState(false);
  /** 配对窗口倒计时的"现在"。只在窗口开着时每秒走一次(见下面的 effect)。 */
  const [pairNow, setPairNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      setStatus(await invoke<ServerStatus>("get_server_status"));
      setProblem(null);
      setLoadedOnce(true);
    } catch (err) {
      // 拿不到状态就如实说拿不到(纯浏览器探针里没有 Tauri 注入, 这里必然走到) ——
      // 绝不能用一份猜测的状态把面板撑起来。
      setProblem(String(err));
    }
  }, []);

  /**
   * 读本机探测快照。**只在打开面板与每次动作之后读**, 不进 4 秒轮询 —— 它要枚举网卡并向
   * Windows 的网络列表问一次, 没必要每 4 秒做一遍; "网络刚换了"这件事用户自己会点"重新检测"。
   *
   * 拿不到**不设 `problem`**: 后端那一步不会失败(任何失败都降级成"这一项没有值"), 走到这里
   * 只可能是 IPC 不通(浏览器探针)—— 那时状态那块已经报了同一件事。拿不到就 `null` → 地址块
   * 整个不渲染, 绝不拿一份猜的列表撑场面。
   */
  const loadHints = useCallback(async () => {
    try {
      setHints(await invoke<NetHints>("get_server_network_hints"));
    } catch {
      setHints(null);
    }
  }, []);

  /**
   * 读配对二维码。与 `loadHints` 同一档代价(要枚举网卡 + 问一次 Windows 的网络类别),
   * 所以同样**不进 4 秒轮询**, 只在打开面板、每次动作之后与"重新检测"时读。
   *
   * 失败时把 `qrKnown` 置回 `false`: 拿不到就什么都不说, 绝不把一次 IPC 失败说成
   * "还没有配对码"。
   */
  const loadQr = useCallback(async () => {
    try {
      setQr(await invoke<PairingQr | null>("get_server_pairing_qr"));
      setQrKnown(true);
    } catch {
      setQr(null);
      setQrKnown(false);
    }
  }, []);

  /**
   * 读配对状态(纯内存读, 与 `pairing_status` 一一对应)。同样不进 4 秒轮询:
   * 配对的变化只有两种来源 —— 用户在这个面板上动作, 或手机发来请求(有事件)。
   *
   * 失败时**不清掉上一份**: 一次 IPC 抖动不该把已有的设备清单说成"没有设备";
   * 失败本身由 `pairError` 如实报出来(`pairing.unavailable`)。
   */
  const loadPairing = useCallback(async () => {
    try {
      setPair(await pairingStatus());
      setPairError(null);
    } catch (err) {
      setPairError(String(err));
    }
  }, []);

  useEffect(() => {
    if (!open) return; // 关着的时候不轮询: 一次 invoke 也不该白花
    void load();
    void loadHints();
    void loadQr();
    void loadPairing();
    const id = window.setInterval(() => void load(), 4000);
    return () => window.clearInterval(id);
  }, [open, load, loadHints, loadQr, loadPairing]);

  /**
   * 面板开着时跟随配对事件:
   *   · `pairing-request` 只带**一条**新请求 —— 重读一次权威状态即可(不自己拼列表);
   *   · `pairing-changed` 本身就是一份完整 `PairingStatus`(批准/拒绝/过期/移除之后),
   *     直接覆盖。
   * 事件通道在浏览器探针 / 尚未实现的后端里不存在; 那不是错误 —— 面板靠每次动作后的
   * 重读照旧工作, 只是不会自己跳出新请求。
   */
  useEffect(() => {
    if (!open) return;
    let alive = true;
    let offRequest: (() => void) | undefined;
    let offChanged: (() => void) | undefined;
    void (async () => {
      try {
        const off = await onPairingRequest(() => { if (alive) void loadPairing(); });
        if (alive) offRequest = off; else off();
      } catch { /* 没有事件通道: 忽略 */ }
      try {
        const off = await onPairingChanged((s) => { if (alive) setPair(s); });
        if (alive) offChanged = off; else off();
      } catch { /* 同上 */ }
    })();
    return () => {
      alive = false;
      offRequest?.();
      offChanged?.();
    };
  }, [open, loadPairing]);

  /**
   * 5 分钟倒计时。只在窗口真的开着时每秒走一次; 打开窗口那一下先把"现在"对一次表
   * (初始 state 可能是几分钟前挂载时取的, 直接拿来算会多出好几分钟)。
   * `useLayoutEffect`: 在 paint 前对表, 避免窗口刚读到 / 刚打开的那一帧显示一个错的剩余时间。
   */
  useLayoutEffect(() => {
    if (!open || !pair?.open) return;
    setPairNow(Date.now());
    const id = window.setInterval(() => setPairNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [open, pair?.open, pair?.expiresAt]);

  /**
   * 所有动作共用同一条收尾: 忙 → 做 → 失败就显示后端那句人话 → **无论如何**重读一次权威状态。
   *
   * 重读是必需的, 不是保险: 开启失败时后端**刻意不回滚开关**(开关仍是"开"、服务没在跑、
   * 理由在 `lastError`), 只有重读才能让界面显示这个真实组合。探测结果一起重读: 一次动作之后
   * 网络类别可能已经变了(用户刚换 WiFi 再点开关)。
   */
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (err) {
      setProblem(String(err));
    } finally {
      setBusy(false);
      void load();
      void loadHints();
      // 二维码也要重读(Fix 1): 它就是"服务到底在不在监听"的另一面, 而**端口可能在这次动作里
      // 变过**(被占就顺延)。不重读, 上一次那份 `qr` 会在服务重新起来之后被画出来 ——
      // 那正好是这次要消灭的那种"图上是 8765、真正绑的是 8766"。
      void loadQr();
    }
  };

  /**
   * 配对动作的收尾: 与 `run` 同一套纪律(忙 → 做 → 失败显示后端原话 → 重读权威状态),
   * 但**只重读配对状态** —— 开窗 / 批准 / 拒绝 / 移除都不会改变服务的监听状态,
   * 没必要连带重新枚举网卡。
   */
  const runPairing = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
    } catch (err) {
      setProblem(String(err));
    } finally {
      setBusy(false);
      void loadPairing();
    }
  };

  /** 打开配对窗口。命令已经把 expiresAt 回来了, 先点亮倒计时, 权威状态随后覆盖。 */
  const openPairing = () => {
    // 服务没在监听时开窗口没有意义：不会广播，手机也发现不到这台电脑。
    if (!status?.running) return;
    runPairing(async () => {
      const window_ = await openPairingWindow();
      setPair((prev) => ({
        open: true,
        expiresAt: window_.expiresAt,
        pending: prev?.pending ?? [],
        paired: prev?.paired ?? [],
      }));
      setPairNow(Date.now());
    });
  };

  const closePairing = () =>
    runPairing(async () => {
      await closePairingWindow();
      setPair((prev) => (prev ? { ...prev, open: false, expiresAt: undefined } : prev));
    });

  /** 允许 / 拒绝共用一条路径: 成功后先把这一条移出列表, 事件与重读会再校准一次。 */
  const resolvePairing = (requestId: string, allow: boolean) =>
    runPairing(async () => {
      if (allow) await approvePairing(requestId);
      else await denyPairing(requestId);
      setPair((prev) =>
        prev ? { ...prev, pending: prev.pending.filter((p) => p.requestId !== requestId) } : prev,
      );
    });

  /** v1 的「移除」只是忘记; 不吊销 token(要吊销走「重置」)。 */
  const forgetDevice = (deviceId: string) =>
    runPairing(async () => {
      await forgetPairedDevice(deviceId);
      setPair((prev) =>
        prev ? { ...prev, paired: prev.paired.filter((d) => d.deviceId !== deviceId) } : prev,
      );
    });

  const copyToken = async () => {
    const token = status?.token ?? "";
    if (!token) return;
    const done = () => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    };
    try {
      await navigator.clipboard.writeText(token);
      done();
    } catch {
      // WebView 里 clipboard API 可能不可用(权限/非安全上下文): 用"选中 + execCommand"兜底。
      // 为一次复制去引 clipboard 插件不值当。
      const ta = document.createElement("textarea");
      ta.value = token;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
      if (ok) done();
      else setProblem(t("server.copyFailed"));
    }
  };

  const rotateToken = async () => {
    // 两段式确认: 轮换会让**所有**手机重新配对, 一次误点代价不小; 而 WebView 里
    // window.confirm 的行为不一致, 走对话框插件又要多一次 IPC —— 就地两段最稳、也最可读。
    if (!confirmRotate) {
      setConfirmRotate(true);
      window.setTimeout(() => setConfirmRotate(false), 5000);
      return;
    }
    setConfirmRotate(false);
    await run(() => invoke("rotate_server_token"));
  };

  const addShare = async () => {
    const path = draftPath.trim();
    if (!path) return;
    await run(async () => {
      await invoke<string[]>("add_share", { path });
      setDraftPath(""); // 只有成功才清空: 失败时留着输入, 用户改一改就能重试
    });
  };

  const removeShare = (path: string) => run(() => invoke<string[]>("remove_share", { path }));

  const browseForShare = async () => {
    try {
      const picked = await openDialog({ directory: true, title: t("server.sharesLabel") });
      if (typeof picked === "string" && picked) setDraftPath(picked);
    } catch (err) {
      setProblem(String(err));
    }
  };

  const token = status?.token ?? "";
  const shares = status?.shares ?? [];
  const disabled = busy || !status;

  /** 把一条候选地址拼成手机要填的完整 URL(端口取状态里那个)。 */
  const lanUrl = (address: string) => `http://${address}:${status?.port ?? 0}`;

  const copyAddress = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedAddr(url);
      window.setTimeout(() => setCopiedAddr((v) => (v === url ? null : v)), 1500);
    } catch {
      // 复制不了不是致命的: 地址本身就是可见、可选的文本(见那段 <code> 的 select-all)。
      setProblem(t("server.copyFailed"));
    }
  };

  /** 用户点了"我了解风险，仍要开启" —— **只有这一个动作**会带 `confirmPublic: true`。 */
  const confirmAndEnable = () =>
    run(() => invoke("set_server_enabled", { enabled: true, confirmPublic: true }));

  /**
   * 什么时候显示"警告 + 二次确认入口": 当前网络**不是"专用"**那一档的时候。
   *   · `public` —— 后端一定会拒(网络被 Windows 标为公用);
   *   · `unknown` —— 后端**也**一定会拒(Fix 1 之后: 读不出类别同样要求确认, fail-closed)。
   *
   * ⚠️ 这一条**不是**判定本身: 能不能开只由后端的 `network::should_refuse_to_start` 说了算。
   * 前端这一份最多让入口早显示或晚显示一会儿, **绝不会**让一次公用网络上的开启静默发生 ——
   * 那才是规格 §4.3 要的那条保证。反过来也成立: 这里少显示了一次, 用户点开关时后端仍会拒并
   * 把理由放进 `lastError`(下一块就会显示出来)。
   *
   * ── minor ④ · 快照拿不到时的兜底 ──────────────────────────────────────────
   * `hints === null`(探测那一次 IPC 失败)时上面这条推出 `null` → 整块(含那个确认按钮)消失,
   * 而后端照样会拒 —— 用户被卡在"开关点不动、也没有确认入口"。所以快照拿不到时改看**理由**:
   * `lastError` 里装着那道防护的拒绝, 就按 `unknown` 渲染(标题那句"读不到当前网络的类别"
   * 对"快照拿不到"这个现场也是实话; 究竟是公用还是读不出来, 上面那块 `lastError` 已经写明)。
   * 快照**读到了**就以它为准 —— 那时理由可能是上一次动作留下的旧话, 不该拿它盖住新事实。
   */
  const guardRefusedByBackend = (status?.lastError ?? "").includes(GUARD_REFUSAL_MARKER);
  const guardProfile: "public" | "unknown" | null = hints
    ? hints.profile !== "private"
      ? hints.profile
      : null
    : guardRefusedByBackend
      ? "unknown"
      : null;

  const firewallHintText =
    hints?.firewallHint === FIREWALL_HINT_ALLOW_PRIVATE
      ? t("server.firewallHint")
      : t("server.firewallHintGeneric");

  /** "这次确认过"那条记录(后端 `ServerStatus.publicAckAt`)。 */
  const ackText = (() => {
    const at = status?.publicAckAt ?? null;
    if (at === null) return null;
    // 0 = 确认过, 但系统时钟读不出来(见后端 `record_public_ack`)。
    return at > 0
      ? t("server.publicAck", { time: new Date(at * 1000).toLocaleString() })
      : t("server.publicAckNoTime");
  })();

  /**
   * 配对窗口是否**还**开着。`expiresAt` 已过就按"关了"渲染: 倒计时走到 0 之后
   * 还画着「已打开 · 剩余 0:00」是句假话。后端下次被问到时也会给出 open=false
   * (重新开门时会拿到新的 expiresAt, 所以这里不会挡住正常操作)。
   */
  const pairingWindowActive =
    !!pair && pair.open && (pair.expiresAt === undefined || pair.expiresAt > pairNow);
  const pairingRemaining =
    pair?.expiresAt !== undefined ? formatCountdown(pair.expiresAt - pairNow) : null;

  // 状态行 —— 三句话各自对应一个真实状态, 不合并、不含糊:
  //   · 开着且在跑 → 把地址念出来(用户就是拿它填手机的);
  //   · 开着但没在跑 → 直说"你要它开, 它没在跑"(理由在下面的错误块里);
  //   · 没开 → 说"已关闭", 并**带上那句有界窗口的说明** —— "关"不等于"信号发出的一瞬间
  //     所有连接都断了"(serve 任务收敛前端口还能完成握手, 实测最坏 63ms)。
  const stateText = !status
    ? null
    : status.enabled && status.running
      ? t("server.listening", { url: status.url })
      : status.enabled
        ? t("server.wantedNotRunning")
        : t("server.offNote");

  return (
    <div className="min-w-0 space-y-2">
      {/* 标题行: 状态点 + 标题 + 开/关胶囊 + 开关。开关是**用户的选择**, 胶囊是"这一份选择
          在盘上写着什么", 状态行是"此刻的真相" —— 三者一起才说清, 因为"开着但没在跑"正是最
          需要被看见的那个组合。 */}
      <div className="flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={`inline-block size-2 rounded-full shrink-0 ${status?.running ? "bg-brand" : "bg-muted-foreground/40"}`}
            />
            <p className="text-sm text-foreground">{t("server.title")}</p>
            <span className="text-xs text-muted-foreground">
              {status ? (status.enabled ? t("server.on") : t("server.off")) : ""}
            </span>
          </div>
          <p className="text-xs text-muted-foreground break-words pl-[14px]">{stateText ?? t("server.switchDesc")}</p>
        </div>
        <Toggle
          checked={status?.enabled ?? false}
          disabled={disabled}
          onChange={() =>
            void run(() =>
              invoke("set_server_enabled", {
                enabled: !(status?.enabled ?? false),
                // 开关本身**永不**带确认: 公用网络下它会被后端拒(理由进 lastError), 要开就
                // 必须走下面那个显式确认按钮。于是"静默开启"在结构上不成立。
                confirmPublic: false,
              }),
            )
          }
        />
      </div>

      {/* ── M4′ Task 2 · 网络防护: 警告 + 二次确认 ──
          「公用」正是"不可信局域网"那一档: 明文 HTTP 下配对码可能被同网段设备嗅探(规格 §4.3)。
          「读不到类别」(unknown)在后端是**同一档严格程度**(Fix 1: 只有读到"专用"才允许静默
          启动), 所以这里也只给标题 + 同一个确认入口 —— 两档都靠 `guardProfile` 驱动, 见上。
          确认**只对这一次开启有效** —— 它由后端记进状态(`publicAckAt`), 重启后重新问一次。 */}
      {guardProfile !== null && (
        <div className="rounded-2xl border border-warning/50 bg-warning/10 px-2 py-1.5 text-xs text-muted-foreground space-y-1">
          <p className="font-medium text-foreground">
            {guardProfile === "public" ? t("server.publicTitle") : t("server.profileUnknown")}
          </p>
          {guardProfile === "public" && (
            <>
              <p className="break-words">{t("server.publicWarn")}</p>
              <p className="break-words">{t("server.publicOffer")}</p>
            </>
          )}
          {/* 二次确认按钮只在"没在跑"时出现: 已经在跑说明这一次开启**已经**确认过了(状态里那条
              `publicAckAt` 就是它), 再摆一个"仍要开启"只会让人以为哪里没点上。 */}
          {!status?.running && (
            <DialogAction
              variant="warning"
              disabled={busy}
              onClick={() => void confirmAndEnable()}
            >
              {t("server.publicConfirm")}
            </DialogAction>
          )}
        </div>
      )}

      {/* "这次开启是有人确认过的"那条记录(仅本次运行)。它不是豁免凭证 —— 每次开启都要当场确认。 */}
      {ackText && <p className="text-xs text-muted-foreground">{ackText}</p>}

      {/* 检测到不是局域网的地址: **只警告**。这里刻意没有任何"端口转发 / 公网暴露"入口
          (规格 §4.3 明确不做, 也不做成一键)。 */}
      {hints && hints.publicIpv4.length > 0 && (
        <div className="rounded-2xl border-l-2 border-warning/70 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground space-y-0.5">
          <p className="font-medium text-foreground">{t("server.publicIpTitle")}</p>
          <p className="break-words">
            {t("server.publicIpWarn", { list: hints.publicIpv4.join("、") })}
          </p>
        </div>
      )}

      {(problem || status?.lastError) && (
        <div className="rounded-2xl border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-xs text-destructive space-y-0.5">
          {status?.lastError && (
            <p className="break-words">
              <span className="font-medium">{t("server.lastError")}: </span>
              {status.lastError}
            </p>
          )}
          {problem && (
            <p className="break-words">
              {loadedOnce
                ? t("server.actionFailed", { reason: problem })
                : t("server.unavailable", { reason: problem })}
            </p>
          )}
        </div>
      )}

      {/* ── 2026-10-25 · mDNS 配对(主路径) ──
          手机在同一 WiFi 下自动发现这台电脑, 用户在电脑上点「允许」才算配对成功。
          这一块只做三件事, 每一件都对应 §0.3 的一条契约:
            · 配对窗口: 开 / 关 + 5 分钟倒计时(`open_pairing_window` / `close_pairing_window`);
            · 待确认请求: 允许 / 拒绝(`approve_pairing` / `deny_pairing`) —— 请求只活 60 秒;
            · 已连接设备: 移除(`forget_paired_device`) —— v1 里移除**不吊销** token。
          `pair === null`(还没读到 / 后端还没有这些命令)时**不**画"窗口已关闭": 读不到 ≠ 关着。
          扫码 / 地址 / 配对码整块收进下面的「高级 / 手动配对」, 行为与文案原样保留。 */}
      <div className="space-y-1">
        <p className="text-sm text-foreground">{t("pairing.sectionTitle")}</p>
        <p className="text-xs text-muted-foreground break-words">{t("pairing.windowHint")}</p>

        {pairError && (
          <p className="text-xs text-muted-foreground break-words">
            {t("pairing.unavailable", { reason: pairError })}
          </p>
        )}

        {pair && (
          <>
            {pairingWindowActive ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-brand-strong dark:text-brand-hover break-words">
                  {t("pairing.windowOpen")}
                  {pairingRemaining !== null
                    ? ` · ${t("pairing.remaining", { time: pairingRemaining })}`
                    : ""}
                </p>
                <DialogAction
                  disabled={busy}
                  onClick={() => void closePairing()}
                >
                  {t("pairing.closeWindow")}
                </DialogAction>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground break-words">
                  {status?.running ? t("pairing.windowClosed") : t("pairing.serviceOff")}
                </p>
                <DialogAction
                  variant="primary"
                  disabled={busy || !status?.running}
                  onClick={() => void openPairing()}
                >
                  {t("pairing.openWindow")}
                </DialogAction>
              </div>
            )}

            {pair.pending.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">{t("pairing.pendingTitle")}</p>
                <ul className="space-y-1 min-w-0">
                  {pair.pending.map((p) => (
                    <li key={p.requestId} className="flex items-center gap-2 min-w-0">
                      <div className="flex-1 min-w-0">
                        <p className="truncate text-xs text-foreground" title={p.deviceName}>
                          {p.deviceName}
                        </p>
                        <p className="truncate text-xs text-muted-foreground" title={p.ip}>
                          {p.ip}
                        </p>
                      </div>
                      <DialogAction
                        variant="primary"
                        disabled={busy}
                        onClick={() => void resolvePairing(p.requestId, true)}
                      >
                        {t("pairing.allow")}
                      </DialogAction>
                      <DialogAction
                        disabled={busy}
                        onClick={() => void resolvePairing(p.requestId, false)}
                      >
                        {t("pairing.deny")}
                      </DialogAction>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground break-words">{t("pairing.pendingDesc")}</p>
              </div>
            )}

            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">{t("pairing.pairedDevices")}</p>
              {pair.paired.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("pairing.noDevices")}</p>
              ) : (
                <ul className="space-y-1 min-w-0">
                  {pair.paired.map((d) => (
                    <li key={d.deviceId} className="flex items-center gap-2 min-w-0">
                      <span className="flex-1 min-w-0 truncate text-xs text-foreground" title={d.name}>
                        {d.name}
                      </span>
                      {d.lastSeenAt > 0 && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {t("pairing.lastSeen", {
                            time: new Date(d.lastSeenAt).toLocaleString(),
                          })}
                        </span>
                      )}
                      <DialogAction
                        disabled={busy}
                        aria-label={`${t("pairing.forget")}: ${d.name}`}
                        onClick={() => void forgetDevice(d.deviceId)}
                      >
                        {t("pairing.forget")}
                      </DialogAction>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>

      {/* ── M4′ Task 3 · 只读模式 ──
          它是一条**能力开关**, 与总开关并列但管的是不同的东西: 总开关决定"手机连不连得上",
          这一条决定"连上之后能不能改"。开了之后所有写端点回 403 `forbiddenPath`(复用既有码,
          规格 §5.3), 读端点照常。说明小字 2027-01-01 按用户要求删除, 只留标题。
          状态永远以后端为准(`status.readOnly`), 前端不自己猜。 */}
      <div className="flex items-center justify-between gap-3">
        <p className="flex-1 min-w-0 text-xs text-muted-foreground">{t("server.readOnly")}</p>
        <Toggle
          checked={status?.readOnly ?? false}
          disabled={disabled}
          onChange={() =>
            void run(() =>
              invoke("set_server_read_only", { readOnly: !(status?.readOnly ?? false) }),
            )
          }
        />
      </div>

      {/* ── M4′ Task 2 · 防火墙(规格 §4.2 第 2 条: 局域网模式下"连不上"的第一大原因) ──
          文案按后端给的**机器码**查表(未知码落到通用那句), 所以它跟着界面语言走 ——
          后端不把中文塞进这里。
          它刻意留在「高级 / 手动配对」**外面**: mDNS 发现同样要过防火墙这一关,
          收进默认收起的折叠区就等于把"连不上的第一大原因"藏起来。 */}
      {hints && (
        <div className="space-y-0.5">
          <p className="text-xs text-muted-foreground">{t("server.firewallHintTitle")}</p>
          <p className="rounded-2xl border-l-2 border-warning/70 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
            {firewallHintText}
          </p>
        </div>
      )}

      {/* ── 2026-10-25 · 高级 / 手动配对(默认收起) ──
          配对窗口是主路径; 扫码 / 局域网地址 / 配对码原样保留在这里 —— 它们仍是
          "配对窗口用不了"时唯一能走的路(规格 §4.2 第 1/3 条), 只是不再第一眼就看到。
          **只折叠层级**: 每一句说明、每个按钮的行为都没变。 */}
      <div>
        <button
          type="button"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
          className="-mx-1 flex w-full items-center gap-1 rounded-lg px-1 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
        >
          <span aria-hidden="true" className="chevron-rotate inline-flex" style={{ transform: showAdvanced ? "rotate(90deg)" : "none" }}><Right theme="outline" size={12} strokeWidth={4} /></span>
          {t("pairing.advanced")}
        </button>
        <Collapse open={showAdvanced}>
          <div className="space-y-2 pt-1">

      {/* ── M4′ Task 2 · 局域网地址: 手机配对时填的就是这里的地址(规格 §4.2 第 1 条) ──
          只列**私有网段**的地址(公网地址一个都不在这里, 只在上面的警告里); 每条后面是网卡名
          —— 虚拟网卡(VMware/WSL/虚拟机)的地址多半连不上, 所以后端**只排序不丢弃**, 让用户
          照着网卡名自己判断。"重新检测"是给"刚换了 WiFi"那个现场用的(它不进 4 秒轮询);
          二维码与它同源(同一份探测), 所以这个按钮把两样一起重读。 */}
      {hints && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">{t("server.lanTitle")}</p>
            <DialogAction
              disabled={busy}
              onClick={() => {
                void loadHints();
                void loadQr();
              }}
            >
              {t("server.rescan")}
            </DialogAction>
          </div>
          {hints.lan.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("server.lanEmpty")}</p>
          ) : (
            <ul className="space-y-1 min-w-0">
              {hints.lan.map((l) => {
                const url = lanUrl(l.address);
                return (
                  <li key={l.address} className="flex items-center gap-2 min-w-0">
                    <code
                      className="flex-1 min-w-0 truncate rounded-2xl bg-muted/40 px-2 py-[5px] font-mono text-xs text-foreground select-all"
                      title={url}
                    >
                      {url}
                    </code>
                    <span
                      className="shrink-0 max-w-28 truncate text-xs text-muted-foreground"
                      title={l.interface}
                    >
                      {l.interface}
                    </span>
                    <DialogAction
                      disabled={busy}
                      aria-label={`${t("server.copy")}: ${url}`}
                      onClick={() => void copyAddress(url)}
                    >
                      {copiedAddr === url ? t("server.copied") : t("server.copy")}
                    </DialogAction>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">{t("server.lanDesc")}</p>
        </div>
      )}

      {/* ── M4′ Task 1 · 配对二维码: 手机扫一下, 地址与配对码自动填好(规格 §4.2 第 3 条) ──
          默认收起：手动配置里先给一个醒目按钮，点开才显示并重读一次。
          它与下面那两样是**同一份信息**的两种形态, 顺序也是刻意的: 先二维码(顺手的那条路),
          紧接着就是文本形式的地址与配对码(扫码失败时的退路, 计划 Step 2 明确要求保留)。

          四种状态各自说实话, 不合并:
            · **服务没在监听** → 不画图, 说清原因(`qrNotRunning`)。这一条必须在最前面:
              二维码**看起来**比一句话权威, 而 `status.running` 才回答"手机到底连不连得上"。
              没这道闸, 服务关着时面板会画一张装**配置端口**的码 —— 那个端口此刻没人听,
              甚至可能因为端口被占而与实际绑定的端口不同(Fix 1);
            · `qr` 有值 → 画图 + 一行"用手机扫这个码" + 一行"扫不出来就手输";
            · `qrKnown` 且没有图、但**有**局域网地址 → 只可能是"还没有配对码"(新装/轮换中),
              由 `qrNoToken` 说明;**绝不**画一个空框;
            · 局域网地址本来就没有 → 上面那块 `lanEmpty` 已经说清了(后端也不会回落到公网地址
              或 127.0.0.1 —— 理由见 `server::pairing_of`), 这里一个字都不加, 免得说两遍。

          `dangerouslySetInnerHTML` 在这里是安全的: 这段 SVG 是**后端自己用 `qrcode` 编出来的**,
          内容里只有地址与配对码, 不是任何外部输入。 */}
      <button
        type="button"
        aria-expanded={showQr}
        onClick={() => {
          if (!showQr) void loadQr();
          setShowQr((v) => !v);
        }}
        className="flex w-full items-center justify-center gap-1.5 rounded-2xl bg-brand-solid px-3 py-2 text-sm font-medium text-on-brand-solid transition-colors hover:bg-brand-solid-hover focus-ring"
      >
        <ScanCode theme="outline" size={16} strokeWidth={4} />
        {showQr ? t("server.qrHide") : t("server.qrShow")}
      </button>
      <Collapse open={showQr}>
        {status && !status.running ? (
          // `status === null`(状态还没读到)时不走到这里: 那是"不知道", 不是"没在跑",
          // 拿它当"没在跑"会在面板刚打开的那一瞬间说一句没根据的话。
          <p className="text-xs text-muted-foreground break-words">{t("server.qrNotRunning")}</p>
        ) : qr ? (
          <div className="space-y-1 pt-1">
            <div
              // 尺寸只在这里定: 后端给的是**矢量**, 放大不糊, 所以显示盒子可以放心放大到
              // 面板宽度(最多 256px)。`h-auto` + `w-full` 靠 SVG 自带的 viewBox 保持正方形。
              // 白底是给静区兜底: 后端已经开了 quiet_zone, 这里只是不让深色主题把边距染灰。
              className="w-full max-w-64 rounded-2xl bg-white p-1 [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
              dangerouslySetInnerHTML={{ __html: qr.svg }}
            />
            <p className="text-xs text-muted-foreground break-words">{t("server.qrScanHint")}</p>
            <p className="text-xs text-muted-foreground break-words">{t("server.qrFallback")}</p>
          </div>
        ) : qrKnown && hints && hints.lan.length > 0 ? (
          <p className="text-xs text-muted-foreground break-words pt-1">{t("server.qrNoToken")}</p>
        ) : null}
      </Collapse>

      {/* 配对码: 单行等宽 + 可选中; 复制与轮换各一个按钮(轮换要按两下)。 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{t("server.tokenLabel")}</p>
          <div className="flex items-center gap-1.5">
            <DialogAction
              disabled={!token || busy}
              onClick={() => void copyToken()}
            >
              {copied ? t("server.copied") : t("server.copy")}
            </DialogAction>
            <DialogAction
              variant={confirmRotate ? "dangerOutline" : "default"}
              disabled={!token || busy}
              onClick={() => void rotateToken()}
            >
              {confirmRotate ? t("server.rotateConfirm") : t("server.rotate")}
            </DialogAction>
          </div>
        </div>
        <code className="block max-h-20 overflow-auto no-scrollbar rounded-2xl bg-muted/40 px-2 py-1 font-mono text-xs leading-4 text-foreground break-all select-all">
          {token || t("server.tokenEmpty")}
        </code>
        <p className="text-xs text-muted-foreground">{t("server.tokenDesc")}</p>
      </div>
          </div>
        </Collapse>
      </div>

      {/* 共享目录: 列表可删 + 一行"输入 / 浏览 / 添加"。空列表不是"没问题", 而是
          "谁都访问不了" —— 所以说的是 shareEmpty 那句话, 而不是一个空框。 */}
      <div className="space-y-1 pt-1">
        <SettingSeparator />
        <p className="text-xs text-muted-foreground">{t("server.sharesLabel")}</p>
        {shares.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("server.shareEmpty")}</p>
        ) : (
          <ul className="space-y-1 min-w-0">
            {shares.map((sh) => (
              <li key={sh} className="flex items-center gap-2 min-w-0">
                <span className="flex-1 min-w-0 truncate text-xs text-foreground" title={sh}>{sh}</span>
                <DialogAction
                  disabled={busy}
                  aria-label={`${t("server.remove")}: ${sh}`}
                  onClick={() => void removeShare(sh)}
                >
                  {t("server.remove")}
                </DialogAction>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-1.5">
          <Input
            value={draftPath}
            disabled={busy}
            placeholder={t("server.pathPlaceholder")}
            onChange={(e) => setDraftPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void addShare();
              }
            }}
            className="h-[26px] flex-1 min-w-0 text-xs"
          />
          <DialogAction
            disabled={busy}
            onClick={() => void browseForShare()}
          >
            {t("server.browse")}
          </DialogAction>
          <DialogAction
            disabled={disabled || !draftPath.trim()}
            onClick={() => void addShare()}
          >
            {t("server.add")}
          </DialogAction>
        </div>
        <p className="text-xs text-muted-foreground">{t("server.sharesDesc")}</p>
      </div>

      {/* 排查清单默认收起: 它不是每天都看的东西, 但连不上的时候要在同一屏里能找到
          (所以标题一直在, 点开就是那三条)。 */}
      <div className="pt-1">
        <SettingSeparator />
        <button
          type="button"
          aria-expanded={showTips}
          onClick={() => setShowTips((v) => !v)}
          className="-mx-1 flex w-full items-center gap-1 rounded-lg px-1 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
        >
          <span aria-hidden="true" className="chevron-rotate inline-flex" style={{ transform: showTips ? "rotate(90deg)" : "none" }}><Right theme="outline" size={12} strokeWidth={4} /></span>
          {t("server.tipsTitle")}
        </button>
        <Collapse open={showTips} className="pt-1">
          <ul className="space-y-0.5 pl-4 text-xs text-muted-foreground list-disc">
            <li>{t("server.sleepTip")}</li>
            <li>{t("server.firewallTip")}</li>
            <li>{t("server.appRunningTip")}</li>
          </ul>
        </Collapse>
      </div>
    </div>
  );
}

/** 选项间分隔: 不连续小横条(2027-01-01 用户要求, 调研模仿)。
 *  同类做法: iOS/macOS 分组列表用 1px hairline 内缩对齐文字、Material 内缩
 *  divider 两端留白、Win11 设置卡片内分隔线不横贯; 共性是线比内容短一截、
 *  低透明度不抢眼。IF 行无前置图标, 故左端对齐标题参考线; 右端原停在
 *  控件前 64px 断开, 方案 A 微调(2027-01-01 用户看预览选定)改为与控件
 *  右缘对齐, 不再悬空。1px、border 70% 透明度(深色 white/10%→7%)。 */
function SettingSeparator() {
  return <div aria-hidden="true" className="h-px bg-border/70" />;
}

/** 设置项行: 标题 + 右侧控件。说明小字 2027-01-01 按用户要求全删;
 *  例外: Lightroom 衔接的状态小字保留可见(status, 用户 13:39 确认状态信息
 *  不是说明文案); 其余动态状态(XMP 可写 / 系统不支持)走 hint 悬停提示。 */
function SettingRow({
  title, status, hint, children, dimmed = false,
}: {
  title: string; status?: string; hint?: string; children: React.ReactNode; dimmed?: boolean;
}) {
  return (
    <div title={hint} className={`flex ${status ? "items-start" : "items-center"} justify-between gap-3 ${dimmed ? "opacity-50" : ""}`}>
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-foreground">{title}</p>
        {status && <p className="text-xs text-muted-foreground break-words">{status}</p>}
      </div>
      <div className="flex items-center gap-2 shrink-0">{children}</div>
    </div>
  );
}

/** 透明度滑块 */
function OpacitySlider({
  value, onChange, disabled, label,
}: {
  value: number; onChange: (v: number) => void; disabled?: boolean; label: string;
}) {
  return (
    <Slider
      value={value}
      onChange={onChange}
      disabled={disabled}
      aria-label={label}
      valueText={`${value}%`}
      className="w-40"
    />
  );
}

/** IF 应用图标(与 public/favicon.svg 同一图形, 内联 SVG 不新增二进制资源) */
function AppIconMark({ size = 88 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" role="img" aria-label="ImageFilter" className="shrink-0 drop-shadow-sm">
      <rect width="128" height="128" rx="20" fill="#18181b" />
      <circle cx="64" cy="48" r="20" fill="none" stroke="#10b981" strokeWidth="6" />
      <path d="M20 120 L64 60 L108 120" fill="none" stroke="#10b981" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SettingsDialog({
  open, onOpenChange, theme, onThemeChange, lang, onLangChange,
  preloadFull, onTogglePreloadFull, transparentBg, onToggleTransparentBg, micaUnsupported, platform,
  autoAdvance, onToggleAutoAdvance,
  showCounts, onToggleShowCounts,
  gridFit, onGridFitChange,
  xmpMode, onXmpModeChange, xmpStatus,
  lrcProbe, lrcMode, onLrcModeChange, onReprobeLightroom,
  glassOpacity, onGlassOpacityChange, backgroundOpacity, onBackgroundOpacityChange, requestedCategory,
}: Props) {
  const { t } = useTranslation();
  // macOS 的能力与 Windows 不同(图库服务未验证 / LrC 衔接种不了) —— 按平台分支, 不只置灰
  const isMac = platform === "macos";

  // 版本号从**二进制**里读(getVersion), 不再写死在源码里 —— 原先那行字面量 "1.1.0"
  // 在 1.1.1 发布之后就变成了假话。__APP_VERSION__ 是构建期注入的兜底, 只为
  // 浏览器里(纯 vite / 探针)也能显示出版本, 真机上永远走 getVersion()。
  const [version, setVersion] = useState<string>(__APP_VERSION__);
  const [update, setUpdate] = useState<UpdateState>({ kind: "idle" });
  // 自动更新插件查到的待安装更新; 有值时按钮再点一下就是下载安装
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [installPct, setInstallPct] = useState<number | null>(null);
  // 关于页隐私协议弹窗(正文见 privacy-policy.ts)
  const [privacyOpen, setPrivacyOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    getVersion()
      .then((v) => { if (alive && v) setVersion(v); })
      .catch(() => { /* 拿不到就留兜底值, 不打扰用户 */ });
    return () => { alive = false; };
  }, []);

  function updateDetailText(d: UpdateDetail): string {
    switch (d.code) {
      case "network": return t("settings.updateErrNetwork");
      case "timeout": return t("settings.updateErrTimeout");
      case "http": return t("settings.updateErrHttp", { code: d.status });
      default: return t("settings.updateErrUnexpected");
    }
  }

  // 五种状态 → 同一个按钮的字面与悬停说明。
  // 刻意**不新增行、不换布局**: 结果替换按钮自己的字面, 这一行的几何和原来那行
  // 版本号逐像素相同 —— 否则设置面板会多出一条滚动条(见下方 max-h 的注释)。
  const { updateLabel, updateHint } = (() => {
    if (installPct !== null) {
      return { updateLabel: t("update.downloadingPct", { n: installPct }), updateHint: undefined };
    }
    switch (update.kind) {
      case "checking":
        return { updateLabel: t("settings.checkingUpdate"), updateHint: undefined };
      case "latest":
        return { updateLabel: t("settings.updateLatest"), updateHint: t("settings.updateLatestHint") };
      case "available":
        return {
          updateLabel: t("settings.updateAvailable", { v: update.version }),
          updateHint: t("settings.updateAvailableHint"),
        };
      case "error":
        return {
          updateLabel: t("settings.updateFailed"),
          updateHint: t("settings.updateFailedHint", { reason: updateDetailText(update.detail) }),
        };
      default:
        return { updateLabel: t("settings.checkUpdate"), updateHint: t("settings.checkUpdateHint") };
    }
  })();

  const installing = installPct !== null;
  const updateBusy = update.kind === "checking" || installing;

  // 手动检查更新: 先走自动更新插件(能直接下载安装); 插件失败
  // (latest.json 尚不存在/无网)退回旧逻辑比版本号, 有新版跳发布页。
  // 查到可安装更新时按钮变成"有新版本", 再点一下下载安装并重启。
  const onUpdateClick = async () => {
    if (updateBusy) return;
    if (pendingUpdate) {
      setInstallPct(0);
      try {
        await installUpdate(pendingUpdate, (pct) => setInstallPct(pct ?? 0));
      } catch {
        setInstallPct(null);
        setPendingUpdate(null);
        setUpdate({ kind: "error", detail: { code: "unexpected" } });
      }
      return;
    }
    if (update.kind === "available") {
      openUrl(update.url).catch(() => { window.open(update.url, "_blank", "noopener"); });
      return;
    }
    setUpdate({ kind: "checking" });
    try {
      const found = await checkAutoUpdate();
      if (found) {
        setPendingUpdate(found);
        setUpdate({ kind: "available", version: found.version, url: "" });
      } else {
        setUpdate({ kind: "latest", version });
      }
    } catch {
      // 插件检查失败已在 auto-update.ts 记日志; 这里记兜底比对的结果
      checkForUpdate(version).then((state) => {
        invoke("write_frontend_log", {
          level: state.kind === "error" ? "warn" : "info",
          message: `更新兜底检查结果: ${state.kind}`,
        }).catch(() => {});
        setUpdate(state);
      });
    }
  };

  // 边车状态: 拼进上面那一行的 desc, **不新增整行** —— 加行要让对话框重新算总高(会话 ③ 第 28 项)。
  // 注意顺序: "不可写"的判断必须排在档位判断**之前** —— 自动降级会把档位改回 off,
  // 若先看档位, 用户就再也看不到"为什么被降级"了。
  const xmpStatusText = (() => {
    if (xmpStatus && !xmpStatus.writable) {
      return t("settings.xmpStatusUnwritable", {
        dir: xmpStatus.dir,
        reason: t(`xmp.err.${xmpErrKey(xmpStatus.code)}`),
      });
    }
    if (xmpMode !== "on") return t("settings.xmpStatusOff");
    if (!xmpStatus) return "";
    return t("settings.xmpStatusWritable", { dir: xmpStatus.dir }) + (xmpStatus.degraded ? t("settings.xmpStatusDegraded") : "");
  })();

  // ── 设置分类(2026-12-31 重构): 长方形左导航 + 右内容 ──
  const [cat, setCat] = useState<SettingsCategoryId>("general");
  const [perfTier, setPerfTier] = useState<PerfTier>(readPerfTier);
  const [reduceMotion, setReduceMotion] = useState(readReduceMotion);
  const [highContrast, setHighContrast] = useState(readHighContrast);
  const [importTemplate, setImportTemplate] = useState(readImportTemplate);
  const [renameStrategy, setRenameStrategy] = useState<RenameStrategy>(readRenameStrategy);
  const [openLr, setOpenLr] = useState(readOpenLrAfterImport);
  const [keymap, setKeymap] = useState(readKeymap);
  const [keyConflictMsg, setKeyConflictMsg] = useState(false);
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  // 备份导入 / 缓存操作失败的就地提示(以前 catch {} 静默, 用户以为成功了)
  const [backupError, setBackupError] = useState<string | null>(null);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [cacheLimit, setCacheLimit] = useState<number>(() => {
    try { return Number(localStorage.getItem("imagefilter-cache-limit-mb") ?? 1024); } catch { return 1024; }
  });
  useEffect(() => {
    if (!open || cat !== "browse") return;
    invoke<{ total: number }>("cache_stats").then((st) => setCacheBytes(st.total)).catch(() => {});
  }, [open, cat]);
  useEffect(() => {
    if (requestedCategory) setCat(requestedCategory.id);
  }, [requestedCategory]);
  const navRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const indicatorYRef = useRef(0);
  const indicatorHandleRef = useRef<SpringHandle | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const paneHandleRef = useRef<SpringHandle | null>(null);
  const paneTitleRef = useRef<HTMLDivElement>(null);
  const paneTitleHandleRef = useRef<SpringHandle | null>(null);
  const catIcons: Record<SettingsCategoryId, React.ReactNode> = {
    general: <Setting theme="outline" size={14} strokeWidth={4} />,
    appearance: <Platte theme="outline" size={14} strokeWidth={4} />,
    browse: <FolderOpen theme="outline" size={14} strokeWidth={4} />,
    import: <ImportAndExport theme="outline" size={14} strokeWidth={4} />,
    companion: <Phone theme="outline" size={14} strokeWidth={4} />,
    help: <Help theme="outline" size={14} strokeWidth={4} />,
    about: <Info theme="outline" size={14} strokeWidth={4} />,
  };
  // 选中指示流动: 弹簧驱动 translateY 到目标项, 快速连点继承速度
  useLayoutEffect(() => {
    if (!open) return;
    const nav = navRef.current;
    const ind = indicatorRef.current;
    if (!nav || !ind) return;
    const btn = nav.querySelector<HTMLElement>(`[data-cat="${cat}"]`);
    if (!btn) return;
    const target = btn.offsetTop;
    // 高度只在起步量一次并写好: onUpdate 每帧读 offsetHeight 是
    // 强制同步布局(layout thrash), 且高度动画中途本就不变
    ind.style.height = `${btn.offsetHeight}px`;
    const prev = indicatorHandleRef.current;
    const velocity = prev && !prev.done ? prev.velocity : [0];
    prev?.stop();
    indicatorHandleRef.current = animateSpring({
      from: [indicatorYRef.current],
      to: [target],
      config: MOTION_TUNING.settingsNavSpring,
      velocity,
      restEps: 0.05,
      onUpdate: ([y]) => {
        indicatorYRef.current = y;
        ind.style.transform = `translateY(${y}px)`;
      },
    });
    // 内容切换: 新分类内容弹簧上浮浮现(与弹窗交错同一语言)
    const pane = paneRef.current;
    if (pane) {
      // 快速连点分类: 停掉上一条内容弹簧, 否则两条一起写 opacity/transform 打架
      paneHandleRef.current?.stop();
      paneHandleRef.current = animateSpring({
        from: [0],
        to: [1],
        config: "snappy",
        restEps: 0.001,
        onUpdate: ([q]) => {
          pane.style.opacity = String(Math.min(1, q * 1.4));
          pane.style.transform = `translateY(${MOTION_TUNING.settingsPaneRisePx * (1 - q)}px)`;
        },
        onRest: () => { pane.style.opacity = ""; pane.style.transform = ""; },
      });
    }
    // 页面标题与内容同语言轻浮现: 只动透明度与 4px 位移, 不抢戏
    const title = paneTitleRef.current;
    if (title) {
      paneTitleHandleRef.current?.stop();
      paneTitleHandleRef.current = animateSpring({
        from: [0],
        to: [1],
        config: "snappy",
        restEps: 0.001,
        onUpdate: ([q]) => {
          title.style.opacity = String(Math.min(1, q * 1.4));
          title.style.transform = `translateY(${4 * (1 - q)}px)`;
        },
        onRest: () => { title.style.opacity = ""; title.style.transform = ""; },
      });
    }
  }, [cat, open]);
  useEffect(() => () => {
    indicatorHandleRef.current?.stop();
    paneHandleRef.current?.stop();
    paneTitleHandleRef.current?.stop();
  }, []);

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* max-h 从 80vh 抬到 88vh + 行距 4→3: 让设置行尽量一屏放下。
          no-scrollbar 兜底: 万一窗口太矮还是要滚, 滚轮/触控板照旧可用, 但不显示侧边滚动条。 */}
      <DialogContent stagger size="3xl" className="flex w-[760px] h-[480px] max-h-[88vh] flex-row gap-0 overflow-hidden p-0">
        {/* 左分类导航: 长方形设置页的骨架。选中指示是独立浮层,
            弹簧流动到目标项(见上方 effect), 不是每项自己亮背景硬切。 */}
        <div data-dialog-stagger className="flex w-[152px] shrink-0 flex-col border-r border-border bg-muted/30 px-2 py-3">
          <DialogHeader className="px-2 pb-3">
            <DialogTitle>{t("settings.title")}</DialogTitle>
            <DialogDescription className="sr-only">{t("settings.subtitle")}</DialogDescription>
          </DialogHeader>
          <div
            ref={navRef}
            className="relative flex flex-col gap-0.5"
            role="tablist"
            aria-orientation="vertical"
            aria-label={t("settings.title")}
            onKeyDown={(e) => {
              // tablist 键盘规范: 上下方向键/Home/End 移动并选中(roving tabindex)
              const ids = SETTINGS_CATEGORIES.map((c) => c.id);
              const i = ids.indexOf(cat);
              const next =
                e.key === "ArrowDown" ? ids[(i + 1) % ids.length]
                : e.key === "ArrowUp" ? ids[(i - 1 + ids.length) % ids.length]
                : e.key === "Home" ? ids[0]
                : e.key === "End" ? ids[ids.length - 1]
                : null;
              if (!next) return;
              e.preventDefault();
              setCat(next);
              navRef.current?.querySelector<HTMLElement>(`[data-cat="${next}"]`)?.focus();
            }}
          >
            <div
              ref={indicatorRef}
              aria-hidden="true"
              className="absolute inset-x-0 top-0 rounded-lg bg-zinc-800 ring-1 ring-hairline"
              style={{ height: 32 }}
            />
            {SETTINGS_CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="tab"
                id={`settings-tab-${c.id}`}
                aria-selected={cat === c.id}
                aria-controls="settings-panel"
                tabIndex={cat === c.id ? 0 : -1}
                data-cat={c.id}
                onClick={() => setCat(c.id)}
                className={`relative z-10 flex h-8 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors focus-ring ${
                  cat === c.id ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span aria-hidden="true" className={cat === c.id ? "text-brand" : ""}>{catIcons[c.id]}</span>
                {t(`settings.cat.${c.id}`)}
              </button>
            ))}
          </div>
        </div>
        <div
          data-dialog-stagger
          role="tabpanel"
          id="settings-panel"
          aria-labelledby={`settings-tab-${cat}`}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* 关闭按钮避让带: DialogContent 的关闭按钮绝对定位在弹窗右上角,
              而这里首行控件右对齐贴边 —— 不留这条带, 开关/分段控件会顶到
              关闭按钮底下重叠(2027-01-01 用户截图)。带本身不滚动, 滚动区
              从带下方开始, 长内容(手机伴侣)滚动时也不会从按钮底下穿过。
              高度几何见 settings-layout.ts(有单测钉住)。 */}
          {/* 避让带只留关闭按钮(方案 B, 2027-01-01 用户选定): 标题曾住带内
              与关闭按钮同行, 像第二个弹窗标题且与左导航重复, 已移入内容流。 */}
          <div aria-hidden="true" className="shrink-0" style={{ height: SETTINGS_CLOSE_RESERVE_PX }} />
          <div className="min-h-0 flex-1 overflow-auto no-scrollbar">
        {/* Phase 7 加了第 10 行(Lightroom), 而那一段又比其他行高一档(三档按钮 + 重新检测)。
            为守住"一屏放下、不出现滚动条"这条前置约束, 行距 3→2 并同步把这一行的
            py-1.5 收到 py-1(见该行): 两处必须一起改, 只收其中一处仍会超。 */}
        {/* min-w-0 **必须**在: DialogContent 是一张 grid, 而 grid item 的 `min-width` 默认是
            auto —— 于是这里面任何一个"不会换行的长串"(共享目录的完整路径就是)都会把 grid 轨道
            撑到超过对话框的 420px, 内容横向溢出(滚动条又被 no-scrollbar 藏掉), 右侧的"移除"
            按钮直接跑到框外。给它一个 min-w-0, 轨道就老老实实按 420px 算, 里面的 truncate /
            break-words 才真的生效。 */}
        <div ref={paneRef} className="min-w-0 space-y-3 px-5 pb-5 pt-1">
          {/* 页面标题在内容流第一行(方案 B 标题进内容流 + A 微调 16px): 16px 标题, 长页随内容滚走;
              副说明小字 2027-01-01 按用户要求删除。关于页已有大图标中轴纵排,
              不再加大标题。mb-1.5 + space-y-3 = 标题与首个设置项隔 18px。 */}
          {cat !== "about" && (
            <div ref={paneTitleRef} className="mb-1.5">
              <h2 className="text-[16px] leading-snug font-semibold tracking-[-0.01em] text-foreground">
                {t(`settings.cat.${cat}`)}
              </h2>
            </div>
          )}
          {cat === "general" && (<>
          <SettingRow title={t("settings.language")}>
            <SegmentedControl
              value={lang}
              onChange={onLangChange}
              options={[
                { value: "zh", label: "中文" },
                { value: "en", label: "EN" },
              ] as const}
            />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.theme")}>
            <SegmentedControl
              value={theme}
              onChange={onThemeChange}
              options={[
                { value: "light", label: t("settings.light") },
                { value: "dark", label: t("settings.dark") },
                { value: "system", label: t("settings.system") },
              ] as const}
            />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.reduceMotion")}>
            <Toggle checked={reduceMotion} onChange={() => {
              const v = !reduceMotion; setReduceMotion(v); writeReduceMotion(v); applyAccessibility();
            }} />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.highContrast")}>
            <Toggle checked={highContrast} onChange={() => {
              const v = !highContrast; setHighContrast(v); writeHighContrast(v); applyAccessibility();
            }} />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.backup")} status={backupError ?? undefined}>
            <Button variant="outline" size="sm" onClick={() => {
              const blob = new Blob([exportBackup()], { type: "application/json" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob); a.download = "imagefilter-backup.json"; a.click();
              URL.revokeObjectURL(a.href);
            }}>{t("settings.backupExport")}</Button>
            <Button variant="outline" size="sm" onClick={() => {
              const input = document.createElement("input");
              input.type = "file"; input.accept = ".json";
              input.onchange = async () => {
                const f = input.files?.[0]; if (!f) return;
                try {
                  importBackup(await f.text());
                  applyAccessibility();
                  setBackupError(null);
                } catch (e) {
                  logError(`导入备份失败: ${describeError(e)}`);
                  setBackupError(t("settings.backupImportFailed"));
                }
              };
              input.click();
            }}>{t("settings.backupImport")}</Button>
          </SettingRow>

          </>)}
          {cat === "browse" && (<>
          <SettingRow title={t("settings.preload")}>
            <Toggle checked={preloadFull} onChange={onTogglePreloadFull} />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.autoAdvance")}>
            <Toggle checked={autoAdvance} onChange={onToggleAutoAdvance} />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.showCounts")}>
            <Toggle checked={showCounts} onChange={onToggleShowCounts} />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.gridFit")}>
            <SegmentedControl
              value={gridFit}
              onChange={onGridFitChange}
              options={[
                { value: "fit" as const, label: t("settings.gridFitFit") },
                { value: "fill" as const, label: t("settings.gridFitFill") },
              ]}
            />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.perfTier")}>
            <SegmentedControl value={perfTier} onChange={(v: PerfTier) => { setPerfTier(v); writePerfTier(v); }}
              options={[
                { value: "eco" as const, label: t("settings.perfEco") },
                { value: "balanced" as const, label: t("settings.perfBalanced") },
                { value: "turbo" as const, label: t("settings.perfTurbo") },
              ]} />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.cacheUsage")} status={cacheError ?? (cacheBytes === null ? "…" : `${(cacheBytes / 1048576).toFixed(1)} MB`)}>
            <Button variant="outline" size="sm" onClick={() => {
              invoke<number>("cache_clear")
                .then(() => { setCacheBytes(0); setCacheError(null); })
                .catch((e) => {
                  logError(`清理缓存失败: ${describeError(e)}`);
                  setCacheError(t("settings.cacheClearFailed"));
                });
            }}>{t("settings.cacheClear")}</Button>
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.cacheLimit")}>
            <SegmentedControl value={String(cacheLimit)} onChange={(v: string) => {
              const mb = Number(v); setCacheLimit(mb);
              try { localStorage.setItem("imagefilter-cache-limit-mb", String(mb)); } catch {}
              invoke("cache_trim", { limitMb: mb })
                .then(() => {
                  setCacheError(null);
                  return invoke<{ total: number }>("cache_stats")
                    .then((st) => setCacheBytes(st.total))
                    .catch(() => {});
                })
                .catch((e) => {
                  logError(`缓存上限调整失败: ${describeError(e)}`);
                  setCacheError(t("settings.cacheTrimFailed"));
                });
            }} options={[
              { value: "512", label: "512MB" },
              { value: "1024", label: "1GB" },
              { value: "2048", label: "2GB" },
              { value: "0", label: t("settings.cacheUnlimited") },
            ]} />
          </SettingRow>

          </>)}
          {cat === "import" && (<>
          {/* Phase 5: XMP 边车三档。默认"询问"(会话 ⑥ 由"关闭"改来, 见 src/xmp.ts::DEFAULT_XMP_MODE) */}
          <SettingRow
            title={t("settings.xmpMode")}
            hint={xmpStatusText || undefined}
          >
            <SegmentedControl
              value={xmpMode}
              onChange={onXmpModeChange}
              options={[
                { value: "off", label: t("settings.xmpModeOff") },
                { value: "ask", label: t("settings.xmpModeAsk") },
                { value: "on", label: t("settings.xmpModeOn") },
              ] as const}
            />
          </SettingRow>
          <SettingSeparator />

          {/* Phase 7: Lightroom 衔接。三段式与上面的 XMP 行同一套写法。
              探不到 LrC → 整行显示"未检测到"并给一个"重新检测"(用户可能刚装上)。
              "静默导入"这一档**刻意禁用**: 它需要用户先在 LrC 里配好自动导入的监听
              文件夹(本机实测从未配过), 现在给个能点但会报错的选项是骗人。 */}
          <SettingRow
            title={t("settings.lrcMode")}
            status={(() => {
              if (isMac) return t("settings.lrcUnsupportedMac");
              if (!lrcProbe) return t("settings.lrcProbing");
              if (!lrcProbe.found) return t("settings.lrcNotFound");
              const where = lrcProbe.running ? t("settings.lrcRunning") : t("settings.lrcNotRunning");
              return `${lrcProbe.exe ?? ""} · ${where}`;
            })()}
          >
            <SegmentedControl
              size="sm"
              value={lrcMode}
              onChange={onLrcModeChange}
              options={[
                {
                  value: "dialog",
                  label: t("settings.lrcModeDialog"),
                  disabled: isMac,
                },
                {
                  value: "silent",
                  label: t("settings.lrcModeSilent"),
                  disabled: true,
                  title: t("settings.lrcModeSilentWhy"),
                },
              ] as const}
              trailing={
                <button
                  type="button"
                  onClick={onReprobeLightroom}
                  className="px-2 py-1 border-l border-border hover:bg-muted text-muted-foreground focus-ring"
                >
                  {t("settings.lrcReprobe")}
                </button>
              }
            />
          </SettingRow>

          <SettingSeparator />
          <SettingRow title={t("settings.importTemplate")}>
            <Input value={importTemplate} placeholder="{date}" className="w-40"
              onChange={(e) => { setImportTemplate(e.target.value); writeImportTemplate(e.target.value); }} />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.renameStrategy")}>
            <SegmentedControl value={renameStrategy} onChange={(v: RenameStrategy) => {
              setRenameStrategy(v); writeRenameStrategy(v);
            }} options={[
              { value: "rename" as const, label: t("settings.renameRename") },
              { value: "skip" as const, label: t("settings.renameSkip") },
            ]} />
          </SettingRow>
          <SettingSeparator />
          <SettingRow title={t("settings.openLrAfterImport")}>
            <Toggle checked={openLr} onChange={() => {
              const v = !openLr; setOpenLr(v); writeOpenLrAfterImport(v);
            }} />
          </SettingRow>
          </>)}
          {cat === "appearance" && (<>
          {/* Win10 置灰: Mica 在 build < 22000 上不存在, 这个开关打开也没有效果。
              说明文案也一起换掉 —— 只置灰不解释, 用户会以为坏了。 */}
          <SettingRow
            title={t("settings.transparentBg")}
            hint={micaUnsupported ? t("settings.transparentBgUnsupported") : undefined}
          >
            <Toggle checked={transparentBg} onChange={onToggleTransparentBg} disabled={micaUnsupported} />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.transparentBgOpacity")} dimmed={!transparentBg}>
            <OpacitySlider
              value={glassOpacity}
              onChange={onGlassOpacityChange}
              disabled={!transparentBg}
              label={t("settings.transparentBgOpacity")}
            />
          </SettingRow>
          <SettingSeparator />

          <SettingRow title={t("settings.backgroundOpacity")} dimmed={!transparentBg}>
            <OpacitySlider
              value={backgroundOpacity}
              onChange={onBackgroundOpacityChange}
              disabled={!transparentBg}
              label={t("settings.backgroundOpacity")}
            />
          </SettingRow>

          </>)}
          {cat === "companion" && (<>
          {/* Phase 8 · 图库服务(手机端)。放在最下面一行分隔线之上: 它是"整块"而不是一行设置,
              所以自带 border-t 与自己的小标题(不动 App.tsx 的布局 —— 面板全部长在这里)。 */}
          {/* macOS: 图库服务(手机端)在 macOS 上没有验证过 —— 按用户要求整块隐藏 */}
          {isMac ? null : <ServerPanel open={open && cat === "companion"} />}

          </>)}
          {cat === "help" && (<>
          <HelpGuide />
          <SettingSeparator />
          <SettingRow title={t("settings.keymap")} status={keyConflictMsg ? t("settings.keyConflict") : undefined}>
            <span />
          </SettingRow>
          {(["prev","next","zoom","close"] as KeyAction[]).map((action) => (
            <SettingRow key={action} title={t(`settings.key${action[0].toUpperCase()}${action.slice(1)}`)}>
              <Button variant="outline" size="sm" onClick={(e) => {
                const btn = e.currentTarget; btn.textContent = t("settings.keyPress");
                const handler = (ev: KeyboardEvent) => {
                  ev.preventDefault(); window.removeEventListener("keydown", handler, true);
                  if (keyConflict(keymap, action, ev.key)) { setKeyConflictMsg(true); btn.textContent = keymap[action]; return; }
                  setKeyConflictMsg(false);
                  const next = { ...keymap, [action]: ev.key };
                  setKeymap(next); writeKeymap(next);
                };
                window.addEventListener("keydown", handler, true);
              }}>{keymap[action]}</Button>
            </SettingRow>
          ))}
          </>)}
          {cat === "about" && (<>
          {/* 关于页中轴纵排(2027-01-01 用户定): 大图标 → 版本号 → 版权 →
              隐私协议/开源协议 → 检测更新 → 打开日志, 全部居中对齐同一条中轴。
              检查更新只比对版本号(自动更新插件优先, 失败退回比对 tag),
              状态字面替换按钮自己的文案, 几何不变。 */}
          <div className="flex flex-col items-center pt-8 text-center">
            <AppIconMark />
            <p className="mt-4 text-sm text-muted-foreground tabular-nums">{t("settings.version", { v: version })}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("settings.copyright")}</p>
            <div className="mt-3 flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => setPrivacyOpen(true)}
                title={t("settings.privacyPolicyHint")}
                className="rounded-md px-2 py-1 text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-ring"
              >
                {t("settings.privacyPolicy")}
              </button>
              <span aria-hidden="true" className="text-muted-foreground/50">·</span>
              <button
                type="button"
                onClick={() => {
                  const url = "https://github.com/XUTENGXIANG/ImageFilter/blob/master/LICENSE";
                  openUrl(url).catch(() => { window.open(url, "_blank", "noopener"); });
                }}
                title={t("settings.openSourceLicenseHint")}
                className="rounded-md px-2 py-1 text-muted-foreground underline-offset-2 transition-colors hover:text-foreground hover:underline focus-ring"
              >
                {t("settings.openSourceLicense")}
              </button>
            </div>
            {/* role="status" 包着按钮: 字面一变(检查中 → 已是最新 / 有新版本),
                读屏会把新状态念出来。可视文案就是可访问名, 不再另加 aria-label
                (WCAG 2.5.3 名字里要含可见文本)。 */}
            <span role="status" className="mt-6">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onUpdateClick}
                disabled={updateBusy}
                title={updateHint}
                aria-busy={updateBusy || undefined}
                className={`w-44 justify-center ${
                  update.kind === "available" ? "font-medium underline underline-offset-2" : ""
                }`}
              >
                {updateLabel}
              </Button>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => { invoke("open_log_folder").catch(() => {}); }}
              title={t("settings.openLogsHint")}
              className="mt-2 w-44 justify-center text-muted-foreground hover:text-foreground"
            >
              {t("settings.openLogs")}
            </Button>
          </div>
</>)}
                  </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {/* 隐私协议: 正文与交付文件一致, 弹窗内滚动阅读 */}
    <Dialog open={privacyOpen} onOpenChange={setPrivacyOpen}>
      <DialogContent stagger size="2xl" className="flex max-h-[85vh] w-[640px] flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{t("settings.privacyPolicy")}</DialogTitle>
          <DialogDescription>{t("settings.privacyPolicyNote")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain no-scrollbar pr-1">
          <p className="whitespace-pre-line break-words text-[13px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {lang === "en" ? PRIVACY_POLICY_EN : PRIVACY_POLICY_ZH}
          </p>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
