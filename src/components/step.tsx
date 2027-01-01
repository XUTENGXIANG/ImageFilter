// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
export function Step({ num, title, desc }: { num: string; title: string; desc: string }) {
  return (
    <div className="flex gap-3">
      <span className="w-5 h-5 rounded-full bg-zinc-800 text-zinc-300 text-[10px] font-semibold tabular-nums flex items-center justify-center flex-shrink-0 mt-0.5">{num}</span>
      <div>
        <p className="text-[13px] font-medium text-zinc-200 leading-snug">{title}</p>
        <p className="text-[11px] leading-relaxed text-muted-foreground">{desc}</p>
      </div>
    </div>
  );
}
