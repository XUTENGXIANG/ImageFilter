// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { PERF_PROFILES } from "../perf-settings";
describe("perf profiles", () => {
  it("档位单调递增且有硬顶", () => {
    expect(PERF_PROFILES.eco.workersCap).toBeLessThan(PERF_PROFILES.balanced.workersCap);
    expect(PERF_PROFILES.turbo.workersCap).toBeLessThanOrEqual(8);
    expect(PERF_PROFILES.turbo.prefetchRadius).toBeGreaterThan(PERF_PROFILES.eco.prefetchRadius);
  });
});
