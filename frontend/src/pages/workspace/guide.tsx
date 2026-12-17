import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";

import { GuidePanel } from "@/components/settings/settings-dialog";

export function GuidePage() {
  return <div className="mx-auto max-w-3xl space-y-5 pb-10">
    <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl">使用说明</h1>
    <GuidePanel />
    <Link to="/research" className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700">前往研究工作台<ArrowUpRight className="size-4" /></Link>
  </div>;
}
