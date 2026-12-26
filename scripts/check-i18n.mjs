// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 检查中英文文案的 key 是否一一对应: 少一个 key, 界面上就会露出原始 key 或空白。
// 用法: node scripts/check-i18n.mjs
import { readFileSync } from "node:fs";
import ts from "typescript";

function loadKeys(path) {
  const src = readFileSync(path, "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", js)(mod, mod.exports);
  const obj = mod.exports.default;
  const keys = [];
  (function walk(o, prefix) {
    for (const [k, v] of Object.entries(o)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object") walk(v, p);
      else keys.push(p);
    }
  })(obj, "");
  return new Set(keys);
}

const zh = loadKeys(new URL("../src/i18n/zh.ts", import.meta.url));
const en = loadKeys(new URL("../src/i18n/en.ts", import.meta.url));
const missingEn = [...zh].filter((k) => !en.has(k));
const missingZh = [...en].filter((k) => !zh.has(k));

if (missingEn.length || missingZh.length) {
  if (missingEn.length) console.error("en.ts 缺少:", missingEn.join(", "));
  if (missingZh.length) console.error("zh.ts 缺少:", missingZh.join(", "));
  process.exit(1);
}
console.log(`i18n key 对齐: 中英文各 ${zh.size} 条`);
