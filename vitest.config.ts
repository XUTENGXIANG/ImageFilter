// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from "vitest/config";

// 只跑 src/__tests__ 下的正式测试。docs/evidence/scripts/*.test.ts 是历史
// 独立断言脚本(自己 console.log + process.exit), 不是 vitest 用例, 不能扫进来。
export default defineConfig({
  test: {
    include: ["src/__tests__/**/*.test.ts"],
  },
});
