import { useState } from "react";
import { Check, FileSearch, LoaderCircle } from "lucide-react";

import { api } from "@/lib/api";
import type { Message, ResearchEvent } from "@/lib/types";

const toolNames: Record<string, string> = {
  get_comparison: "读取实验核验",
  search_materials: "搜索资料",
  read_evidence: "核查原文",
  propose_update: "检查修订建议",
};

function ProposalCard({ event, message }: { event: ResearchEvent; message: Message }) {
  const data = event.data;
  const [pending, setPending] = useState(false);
  const [appliedLocally, setApplied] = useState(false);
  const [ignored, setIgnored] = useState(false);
  const [error, setError] = useState("");
  const proposalId = typeof data.proposal_id === "string" ? data.proposal_id : undefined;
  const applied = appliedLocally || (!!proposalId && message.proposal_states?.[proposalId] === "applied");
  const canApply = message.status === "completed" && !!message.run_id && !!proposalId;

  async function apply() {
    if (!message.run_id || !proposalId || pending || applied) return;
    setPending(true);
    setError("");
    try {
      await api(`/research/runs/${encodeURIComponent(message.run_id)}/proposals/${encodeURIComponent(proposalId)}/apply`, {
        method: "POST", body: JSON.stringify({ expected_revision: data.revision }),
      });
      setApplied(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "应用建议失败，请重新查看核验记录。");
    } finally {
      setPending(false);
    }
  }

  return <section className="rounded-xl border border-teal-200 bg-teal-50/50 p-4 text-sm text-slate-800">
    <div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-teal-800">修订建议</span><a className="text-xs text-teal-700 hover:underline" href={`/research/comparisons?comparison=${Number(data.comparison_id)}`}>查看核验 #{String(data.comparison_id)}</a></div>
    <p className="mt-2 text-xs text-slate-600">{data.side === "paper" ? "论文" : "运行记录"} · {String(data.field ?? "")} · 版本 {String(data.revision ?? "")}</p>
    <p className="mt-2 break-words font-medium">{data.old_value != null && <span className="mr-2 text-slate-500 line-through">{String(data.old_value)}</span>}{String(data.value ?? "")}</p>
    {typeof data.excerpt === "string" && <blockquote className="mt-2 whitespace-pre-wrap border-l-2 border-teal-300 pl-3 text-xs leading-6 text-slate-700">{data.excerpt}</blockquote>}
    {typeof data.explanation === "string" && <p className="mt-2 text-xs leading-6 text-slate-600">{data.explanation}</p>}
    <div className="mt-3 flex items-center gap-3">
      {applied ? <span className="flex items-center gap-1 text-xs font-medium text-teal-700"><Check className="size-4"/>已采纳</span> : ignored ? <button type="button" onClick={() => setIgnored(false)} className="text-xs text-slate-600 underline">已忽略，重新查看</button> : <><button type="button" disabled={!canApply || pending} onClick={() => void apply()} className="rounded-lg bg-teal-700 px-3 py-2 text-xs font-medium text-white disabled:opacity-50">{pending ? "正在应用…" : "采纳建议"}</button><button type="button" disabled={pending} onClick={() => setIgnored(true)} className="text-xs font-medium text-slate-600">忽略</button></>}
    </div>
    {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    {!canApply && !applied && <p className="mt-2 text-xs text-slate-500">回答成功保存后才能采纳。</p>}
  </section>;
}

export function ComparisonActivity({ message, active }: { message: Message; active: boolean }) {
  const calls = new Map<string, ResearchEvent>();
  const proposals = (message.events ?? []).filter((event) => event.type === "proposal");
  for (const event of message.events ?? []) {
    if (event.type === "tool" && event.data.call_id != null) {
      calls.set(String(event.data.call_id), event);
    }
  }
  const completed = [...calls.values()].filter((event) => event.data.status === "completed").length;
  const failed = [...calls.values()].filter((event) => event.data.status === "failed").length;
  const versions = Object.entries(message.comparison_versions ?? {});
  if (!calls.size && !proposals.length && !versions.length) return null;
  return <div className="my-3 space-y-2">
    {!!versions.length && <p className="flex flex-wrap gap-2 text-xs text-slate-500">依据核验版本 {versions.map(([id, version]) => <a key={id} href={`/research/comparisons?comparison=${id}`} className="rounded bg-slate-100 px-2 py-1 hover:text-blue-700">#{id} · v{version}</a>)}</p>}
    {!!calls.size && <details className="rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-600">
      <summary className="flex cursor-pointer items-center gap-2">
        {active && completed + failed < calls.size ? <LoaderCircle className="size-4 animate-spin text-blue-600"/> : <FileSearch className="size-4 text-teal-700"/>}
        <span>查证过程 · {completed}/{calls.size} 项完成{failed ? ` · ${failed} 项未通过` : ""}</span>
      </summary>
      <ul className="mt-2 space-y-2 border-t border-slate-100 pt-2">
        {[...calls.entries()].map(([id, event]) => <li key={id} className="leading-5">
          <span className="font-medium">{toolNames[String(event.data.name)] ?? "资料操作"}</span> · {String(event.data.message ?? event.data.status ?? "")}
          {Array.isArray(event.data.results) && event.data.results.length > 0 && <ul className="ml-3 mt-1 space-y-1 border-l border-slate-200 pl-3">
            {event.data.results.map((result, index) => <li key={index} className="break-words text-slate-500">
              {String(result.label ?? "")} {String(result.filename ?? result.title ?? "")}{result.page_number ? ` · 第 ${result.page_number} 页` : ""}
              {typeof result.excerpt === "string" && <p className="line-clamp-3 whitespace-pre-wrap">{result.excerpt}</p>}
            </li>)}
          </ul>}
        </li>)}
      </ul>
    </details>}
    {proposals.map((event, index) => <ProposalCard key={String(event.data.proposal_id ?? index)} event={event} message={message}/>)}
  </div>;
}
