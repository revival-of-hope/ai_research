import { BarChart3, BookOpen, Database, KeyRound, X } from "lucide-react";
import { useRef } from "react";

import { ProviderManager } from "@/components/settings/provider-manager";
import { SourcesPanel } from "@/components/settings/sources-panel";
import { UsagePanel } from "@/components/settings/usage-panel";
import type { Provider } from "@/lib/types";
import { useDialogFocus } from "@/lib/use-dialog-focus";
import { cn } from "@/lib/utils";

export type SettingsSection = "providers" | "usage" | "sources" | "guide";
type Props = {
  section: SettingsSection;
  providers: Provider[];
  onSectionChange: (section: SettingsSection) => void;
  onProvidersChanged: (preferredId?: number) => Promise<void>;
  onDocumentsChanged: () => void;
  onClose: () => void;
};
const sections = [
  { id: "providers", label: "模型预设", icon: KeyRound },
  { id: "sources", label: "资料库", icon: Database },
  { id: "usage", label: "Token 用量", icon: BarChart3 },
  { id: "guide", label: "使用说明", icon: BookOpen },
] as const;

export function GuidePanel() {
  return <div className="space-y-5">
    <div><h2 className="text-lg font-semibold text-slate-900">操作流程</h2></div>
    <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200/90 bg-white">
      {[
        ["1", "连接模型", "在模型预设中选择 OpenAI、DeepSeek、Qwen、Claude 或自定义提供方，自动填入地址与推荐模型。全部使用 Responses API；Claude 需填写自己的兼容网关地址。填写 API Key 后可获取接口返回的模型列表，保存后在输入框选择预设。"],
        ["2", "确定回答模式", "快速问答由所选模型直接回答；深度研究会规划研究并协作处理子任务。联网搜索使用模型提供方的官方搜索能力；上传的资料只有在输入框中明确勾选后才会参与本轮检索。"],
        ["3", "调整研究协作", "在左侧边栏切换回答模式；深度研究下可直接调整协作智能体数量和子智能体派生层级。手机上点击顶部模式按钮打开边栏。更多协作任务可能增加耗时与模型用量，快速问答不使用这些研究设置。"],
        ["4", "核对论文与实验", "在实验核验中选择论文和本地实验记录，填写要核对的指标。模型整理后，逐项检查实验条件和结果，查看原文、修改引用，并确认或标记未解决的问题。核验与问答使用同一份资料库、模型设置和历史记录。"],
        ["5", "跟踪过程，阅读结果", "深度研究的计划和智能体任务会在回答中实时更新。快速问答直接显示回答内容。两种模式都可以停止生成，完成后查看来源，复制或导出 Markdown。"],
      ].map(([number, title, text]) => <div key={number} className="flex gap-3.5 p-4 sm:p-5">
        <span className="grid size-6 shrink-0 place-items-center rounded-full bg-blue-50 text-xs font-semibold tabular-nums text-blue-700">{number}</span>
        <div><h3 className="text-sm font-semibold text-slate-800">{title}</h3><p className="mt-1.5 text-xs leading-6 text-slate-600">{text}</p></div>
      </div>)}
    </div>
    <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4"><h3 className="text-xs font-semibold text-slate-700">连接失败时</h3><p className="mt-2 text-xs leading-6 text-slate-600">401/403：检查密钥与账号权限。404：检查 Base URL 是否正确。400/422：检查模型 ID、Responses API 与推理参数是否被服务商支持。推荐模型列表不代表账号已获授权；获取模型列表不发送生成请求，连接测试会发送真实模型请求并产生少量用量。</p></div>
  </div>;
}

export function SettingsDialog(props: Props) {
  const root = useRef<HTMLDivElement>(null);
  useDialogFocus(root, props.onClose);
  return <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/25 p-3 backdrop-blur-[3px] sm:p-5" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose(); }}>
    <div ref={root} role="dialog" aria-modal="true" aria-labelledby="settings-title" className="flex h-[min(820px,calc(100dvh-40px))] w-full max-w-[1040px] flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
      <header className="flex h-15 shrink-0 items-center justify-between border-b border-slate-100 px-5 sm:px-6"><h1 id="settings-title" className="text-sm font-semibold text-slate-900">工作区设置</h1><button type="button" aria-label="关闭设置" onClick={props.onClose} className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"><X className="size-4" /></button></header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav aria-label="设置类别" className="flex shrink-0 gap-1 overflow-x-auto border-b border-slate-100 bg-[#f6f8fb] p-3 md:w-48 md:flex-col md:gap-1.5 md:overflow-visible md:border-b-0 md:border-r md:p-4">{sections.map(({ id, label, icon: Icon }) => <button type="button" key={id} aria-current={props.section === id ? "page" : undefined} onClick={() => props.onSectionChange(id)} className={cn("flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-xs transition-colors", props.section === id ? "bg-white font-semibold text-blue-700 shadow-2xs ring-1 ring-slate-200/75" : "text-slate-600 hover:bg-white/75 hover:text-slate-900")}><Icon className="size-4" />{label}</button>)}</nav>
        <main className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-7">
          {props.section === "providers" && <ProviderManager providers={props.providers} onChanged={props.onProvidersChanged} />}
          {props.section === "sources" && <SourcesPanel onChanged={props.onDocumentsChanged} />}
          {props.section === "usage" && <UsagePanel />}
          {props.section === "guide" && <GuidePanel />}
        </main>
      </div>
    </div>
  </div>;
}
