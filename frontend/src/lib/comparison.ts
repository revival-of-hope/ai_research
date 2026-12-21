import type { Comparison } from "@/lib/comparison-types";

export * from "@/lib/comparison-types";

export function comparisonRevision(comparison: Pick<Comparison, "revision"> | null | undefined): number {
  return Number.isInteger(comparison?.revision) && (comparison?.revision ?? 0) >= 0 ? comparison!.revision : 0;
}

export function comparisonExtraDocumentIds(
  comparison: Pick<Comparison, "paper_document_id" | "run_document_id" | "paper_document_ids" | "run_document_ids">,
  side: "paper" | "run",
): number[] {
  const primary = side === "paper" ? comparison.paper_document_id : comparison.run_document_id;
  const values = side === "paper" ? comparison.paper_document_ids : comparison.run_document_ids;
  return [...new Set((values ?? []).filter((id) => Number.isSafeInteger(id) && id > 0 && id !== primary))];
}

export function comparisonDocumentIds(
  comparison: Pick<Comparison, "paper_document_id" | "run_document_id" | "paper_document_ids" | "run_document_ids">,
  side: "paper" | "run",
): number[] {
  const primary = side === "paper" ? comparison.paper_document_id : comparison.run_document_id;
  return [primary, ...comparisonExtraDocumentIds(comparison, side)]
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

export function comparisonResearchHref(ids: number | number[], conversationId?: number | null): string {
  const params = new URLSearchParams();
  if (Number.isSafeInteger(conversationId) && (conversationId ?? 0) > 0) {
    params.set("conversation", String(conversationId));
  }
  for (const id of (Array.isArray(ids) ? ids : [ids])) {
    if (Number.isSafeInteger(id) && id > 0) params.append("comparison", String(id));
  }
  const query = params.toString();
  return query ? `/research?${query}` : "/research";
}
