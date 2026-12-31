// 焦点峰值/裁切叠加算法基准: node scripts/bench-overlay.mjs
// 用 esbuild(仓库已有依赖)把 TS 纯函数编成临时 mjs 再计时,
// 合成 1280×853(分析上限)纹理图, 报中位耗时。
// 预算: 单次 <50ms(切图后异步算, 不占交互帧; 见 docs/性能预算.md)。
import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const out = join(mkdtempSync(join(tmpdir(), "if-bench-")), "viewer-overlay.mjs");
execSync(`npx esbuild src/viewer-overlay.ts --bundle --format=esm --outfile=${out}`, {
  stdio: "inherit",
});
const { computeOverlayMasks } = await import(pathToFileURL(out).href);

const W = 1280;
const H = 853;
const rgba = new Uint8ClampedArray(W * H * 4);
// 纹理: 正弦条纹 + 噪声 + 一块过曝 + 一块欠曝, 接近真实照片的梯度分布
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4;
    let v = 128 + 70 * Math.sin(x / 9) * Math.cos(y / 7) + (rand() - 0.5) * 36;
    if (x > W * 0.8 && y < H * 0.2) v = 255;
    if (x < W * 0.1 && y > H * 0.85) v = 2;
    rgba[p] = v;
    rgba[p + 1] = v * 0.92;
    rgba[p + 2] = v * 0.85;
    rgba[p + 3] = 255;
  }
}

for (const opts of [
  { peaking: true, clipping: true },
  { peaking: true, clipping: false },
  { peaking: false, clipping: true },
]) {
  const times = [];
  let stats;
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    stats = computeOverlayMasks(rgba, W, H, opts);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  console.log(
    `peaking=${opts.peaking} clipping=${opts.clipping} ` +
      `median=${times[7].toFixed(1)}ms min=${times[0].toFixed(1)}ms ` +
      `peakPx=${stats.peakingPixels} highPx=${stats.clipHighPixels} lowPx=${stats.clipLowPixels}`,
  );
}
