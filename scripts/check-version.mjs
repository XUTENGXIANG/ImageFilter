// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 检查版本号四处是否一致: package.json / src-tauri/Cargo.toml /
// src-tauri/tauri.conf.json / src-tauri/Cargo.lock(image-filter 包)。
// 发版改版本号时漏改一处,安装包/界面/更新检查就会各说各话。
// 用法: node scripts/check-version.mjs
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");

function fromJson(path) {
  return JSON.parse(read(path)).version;
}

function fromCargoToml() {
  // 只取 [package] 段的 version,避免误抓依赖的 version
  const src = read("src-tauri/Cargo.toml");
  const pkg = src.split(/^\[/m).find((s) => s.startsWith("package]"));
  return pkg?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
}

function fromCargoLock() {
  const src = read("src-tauri/Cargo.lock");
  // [[package]] 块中 name = "image-filter" 的那块的 version
  for (const block of src.split("[[package]]")) {
    if (/^name = "image-filter"$/m.test(block)) {
      return block.match(/^version = "([^"]+)"$/m)?.[1];
    }
  }
  return undefined;
}

const places = [
  ["package.json", fromJson("package.json")],
  ["src-tauri/Cargo.toml", fromCargoToml()],
  ["src-tauri/tauri.conf.json", fromJson("src-tauri/tauri.conf.json")],
  ["src-tauri/Cargo.lock (image-filter)", fromCargoLock()],
];

const missing = places.filter(([, v]) => !v);
if (missing.length) {
  for (const [name] of missing) console.error(`读不到版本号: ${name}`);
  process.exit(1);
}

const versions = new Set(places.map(([, v]) => v));
if (versions.size !== 1) {
  console.error("版本号不一致:");
  for (const [name, v] of places) console.error(`  ${name}: ${v}`);
  process.exit(1);
}
console.log(`版本号四处一致: ${places[0][1]}`);
