import { UsagePanel } from "@/components/settings/usage-panel";

export function UsagePage() {
  return <div className="mx-auto max-w-4xl space-y-5 pb-10">
    <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl">Token 用量</h1>
    <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-7"><UsagePanel /></div>
  </div>;
}
