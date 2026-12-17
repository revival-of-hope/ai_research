import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import type { Usage } from "@/lib/types";
import { formatTokens } from "@/lib/utils";

export function UsagePanel() {
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState("");

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError("");
    void api<Usage>("/account/usage").then(setUsage).catch((reason) => {
      setError(reason instanceof Error ? reason.message : "用量加载失败");
    });
  }, [attempt]);

  if (error) return <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs leading-6 text-red-700"><p>{error}</p><button className="mt-2 font-medium underline" onClick={() => setAttempt((value) => value + 1)}>重新加载用量</button></div>;
  if (!usage) return <p className="text-sm text-slate-500">正在加载用量…</p>;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">用量统计</h2>
        <p className="mt-1 text-xs text-slate-500">按模型预设统计调用消耗（今日与本月按服务端 UTC 时间划分）。</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ["今日", usage.today_tokens],
          ["本月", usage.month_tokens],
          ["累计", usage.lifetime_tokens],
        ].map(([label, value]) => (
          <div key={label as string} className="rounded-2xl border border-slate-200/90 bg-slate-50/50 p-4">
            <p className="text-xs font-medium text-slate-500">{label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-slate-900">{formatTokens(value as number)}</p>
          </div>
        ))}
      </div>
      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-800">按模型预设</h3>
        {usage.by_provider.length === 0 && <p className="rounded-2xl border border-slate-200/80 p-6 text-center text-sm text-slate-500">还没有模型调用记录。</p>}
        {usage.by_provider.map((item, index) => {
          const totalIo = item.input_tokens + item.output_tokens;
          const inputPct = totalIo > 0 ? Math.round((item.input_tokens / totalIo) * 100) : 0;
          return (
            <div key={`${item.provider_id}-${index}`} className="rounded-2xl border border-slate-200/90 bg-white p-4">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900">{item.provider_name}</p>
                  <p className="mt-0.5 truncate font-mono text-xs text-slate-500">{item.model}</p>
                </div>
                <p className="shrink-0 text-lg font-semibold tabular-nums text-slate-900">{formatTokens(item.total_tokens)}</p>
              </div>
              {totalIo > 0 && <div className="mt-3 flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                <div className="bg-blue-500" style={{ width: `${inputPct}%` }} />
                <div className="bg-emerald-500" style={{ width: `${100 - inputPct}%` }} />
              </div>}
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs tabular-nums text-slate-600 sm:grid-cols-4">
                <span>今日 <strong className="font-medium text-slate-900">{formatTokens(item.today_tokens)}</strong></span>
                <span>本月 <strong className="font-medium text-slate-900">{formatTokens(item.month_tokens)}</strong></span>
                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-blue-500" aria-hidden="true" />输入 <strong className="font-medium text-slate-900">{formatTokens(item.input_tokens)}</strong></span>
                <span className="inline-flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />输出 <strong className="font-medium text-slate-900">{formatTokens(item.output_tokens)}</strong></span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
