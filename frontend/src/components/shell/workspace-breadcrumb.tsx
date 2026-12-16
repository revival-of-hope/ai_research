import { ChevronRight } from "lucide-react";
import { Fragment } from "react";
import { Link } from "react-router-dom";

export type BreadcrumbParent = {
  label: string;
  to?: string;
};

export function WorkspaceBreadcrumb({ current, parents }: { current: string; parents?: BreadcrumbParent[] }) {
  return <nav aria-label="面包屑" className="flex min-w-0 items-center gap-2 text-sm">
    <Link to="/research" className="shrink-0 text-slate-400 hover:text-blue-700">工作台</Link>
    {parents?.map((parent, index) => <Fragment key={`${parent.label}-${index}`}>
      <ChevronRight className="size-3.5 shrink-0 text-slate-300" aria-hidden="true" />
      {parent.to ? (
        <Link to={parent.to} className="shrink-0 text-slate-400 hover:text-blue-700">{parent.label}</Link>
      ) : (
        <span className="shrink-0 text-slate-400">{parent.label}</span>
      )}
    </Fragment>)}
    <ChevronRight className="size-3.5 shrink-0 text-slate-300" aria-hidden="true" />
    <span aria-current="page" className="min-w-0 truncate font-medium text-slate-700">{current}</span>
  </nav>;
}
