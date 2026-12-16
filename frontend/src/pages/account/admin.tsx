import { LoaderCircle, RefreshCw, Search, ShieldCheck, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Navigate } from "react-router-dom";

import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { AdminUser } from "@/lib/types";
import { formatTokens } from "@/lib/utils";

export function AdminPage() {
  const { user } = useAuth();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<number>();
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { setUsers(await api<AdminUser[]>("/admin/users")); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "账户加载失败"); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (user?.is_admin) void load(); }, [user?.is_admin, load]);
  if (!user?.is_admin) return <Navigate to="/research" replace />;

  async function update(item: AdminUser, changes: { is_active?: boolean; is_admin?: boolean }) {
    setPending(item.id); setError("");
    try {
      const saved = await api<AdminUser>(`/admin/users/${item.id}`, { method: "PATCH", body: JSON.stringify(changes) });
      setUsers((current) => current.map((entry) => entry.id === item.id ? { ...entry, ...saved, total_tokens: saved.total_tokens ?? entry.total_tokens } : entry));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "账户更新失败"); }
    finally { setPending(undefined); }
  }
  const matches = users.filter((item) => item.email.toLocaleLowerCase().includes(query.toLocaleLowerCase()));

  return <div className="mx-auto max-w-5xl space-y-6 pb-10">
    <div className="flex items-start justify-between gap-4"><div><h1 className="flex items-center gap-2.5 text-2xl font-semibold text-slate-900 sm:text-3xl"><ShieldCheck className="size-6 text-blue-600" />用户管理</h1></div><button disabled={loading || pending !== undefined} onClick={() => void load()} className="rounded-xl border border-slate-200 bg-white p-2.5 text-slate-500 transition-colors hover:text-blue-700" aria-label="刷新账户列表"><RefreshCw className={"size-4 " + (loading ? "animate-spin" : "")} /></button></div>
    <div className="grid gap-3 sm:grid-cols-3">{[["账户总数", users.length], ["已启用", users.filter((item) => item.is_active).length], ["管理员", users.filter((item) => item.is_admin).length]].map(([title, count]) => <div key={title} className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs"><p className="text-xs font-medium text-slate-500">{title}</p><p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{count}</p></div>)}</div>
    <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xs"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4 sm:px-5"><h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800"><Users className="size-4 text-slate-500" />账户列表</h2><label className="flex w-52 max-w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-1.5 text-slate-400 focus-within:border-blue-300 focus-within:bg-white"><Search className="size-3.5 shrink-0" /><input aria-label="按邮箱搜索账户" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索邮箱" className="min-w-0 w-full bg-transparent text-xs text-slate-700 outline-none placeholder:text-slate-400" /></label></div>
      {error && <p role="alert" className="m-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-xs leading-6 text-red-700">{error}</p>}
      {loading && !users.length ? <p role="status" className="flex items-center justify-center gap-2 p-12 text-xs text-slate-500"><LoaderCircle className="size-4 animate-spin text-blue-600" />正在读取账户…</p> : !matches.length ? <p className="p-10 text-center text-xs text-slate-500">没有匹配的账户</p> : <ul className="divide-y divide-slate-100">{matches.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 transition-colors hover:bg-slate-50/50 sm:flex-nowrap sm:px-5"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="truncate text-sm font-semibold text-slate-800">{item.email}</p>{item.id === user.id && <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">当前账户</span>}{item.is_admin && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">管理员</span>}<span className={"size-1.5 rounded-full " + (item.is_active ? "bg-emerald-500" : "bg-slate-300")} aria-hidden="true" /><span className="text-xs text-slate-500">{item.is_active ? "已启用" : "已停用"}</span></div><p className="mt-1.5 text-xs tabular-nums text-slate-500">累计 {formatTokens(item.total_tokens)} tokens<span className="mx-2">·</span>注册于 {new Date(item.created_at).toLocaleDateString("zh-CN")}</p></div><div className="flex w-full shrink-0 justify-end gap-2 sm:w-auto"><button disabled={pending !== undefined || item.id === user.id} onClick={() => void update(item, { is_active: !item.is_active })} className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-35">{pending === item.id ? "处理中…" : item.is_active ? "停用账户" : "启用账户"}</button><button disabled={pending !== undefined || item.id === user.id} onClick={() => void update(item, { is_admin: !item.is_admin })} className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-35">{item.is_admin ? "移除管理权限" : "设为管理员"}</button></div></li>)}</ul>}
    </div>
  </div>;
}
