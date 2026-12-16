"""Deterministic regressions for e2e-test3 (paper locator and four-level assessment)."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PACKAGE_ROOT = SCRIPT_DIR.parent
REPO_ROOT = Path(os.environ.get("E2E_REPO_ROOT", PACKAGE_ROOT.parents[0])).resolve()
sys.path.insert(0, str(REPO_ROOT / "backend"))
logging.getLogger("pypdf").setLevel(logging.ERROR)

from app.application.service.comparison import _paper_evidence, _verified_fields
from app.domain.comparison import (
    Evidence,
    assess_comparability,
    build_fields,
    source_contains_excerpt,
)
from app.domain.paper_target import (
    extract_table_rows,
    locate_paper_result,
    normalize_source_text,
    rank_paper_chunks,
)
from app.infrastructure.ingest.extract import extract_text
from app.infrastructure.ingest.split import split_text

failures: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    print(f"[{'PASS' if condition else 'FAIL'}] {name}" + (f" — {detail}" if detail else ""))
    if not condition:
        failures.append(name)


def load_chunks(path: Path) -> list[tuple[int, str]]:
    return list(enumerate(split_text(extract_text(path))))


def locate(chunks, metric, model, table, qualifier):
    selected = rank_paper_chunks(chunks, metric, model, table, qualifier)
    texts = [dict(id=i + 1, ordinal=i, content=text[:3000]) for i, text in sorted(selected)]
    proposed = _paper_evidence(metric, {"model": model, "table": table, "qualifier": qualifier}, texts)
    checked = _verified_fields({"chunks": texts}, proposed)
    result = locate_paper_result(chunks, metric, model, table, qualifier)
    return selected, result, checked


def evidence(value: str, source: int) -> Evidence:
    return Evidence(value, f"Reported: {value}", source)


def compared(**changes):
    report = {
        "dataset": "ImageNet",
        "split": "validation",
        "model": "ResNet-50",
        "training": "ImageNet-1K only",
        "preprocessing": "224x224",
        "metric": "top-1 accuracy",
        "unit": "%",
        "value": "82.7%",
    }
    run = report | changes
    return build_fields(
        {key: evidence(value, 1) for key, value in report.items()},
        {key: evidence(value, 2) for key, value in run.items() if value is not None},
    )


def main() -> int:
    papers = PACKAGE_ROOT / "materials" / "papers"
    tome = load_chunks(papers / "tome.pdf")
    vit = load_chunks(papers / "vit.pdf")

    print("== ToMe Table 11 panel 定位 ==")
    s_chunks, s, s_fields = locate(tome, "top-1 accuracy", "DeiT-S", "Table 11", "r=13, ImageNet-1K")
    _, ti, ti_fields = locate(tome, "top-1 accuracy", "DeiT-Ti", "Table 11", "r=13, ImageNet-1K")
    _, s0, _ = locate(tome, "top-1 accuracy", "DeiT-S", "Table 11", "r=0, ImageNet-1K")
    _, ti0, _ = locate(tome, "top-1 accuracy", "DeiT-Ti", "Table 11", "r=0, ImageNet-1K")
    check("ToMe DeiT-S r=13 -> 79.42", bool(s) and s.value == "79.42", f"value={s.value if s else None}, candidates={len(s_chunks)}")
    check("ToMe DeiT-Ti r=13 -> 71.27", bool(ti) and ti.value == "71.27", f"value={ti.value if ti else None}")
    check("ToMe DeiT-S r=0 -> 79.96", bool(s0) and s0.value == "79.96", f"value={s0.value if s0 else None}")
    check("ToMe DeiT-Ti r=0 -> 71.84", bool(ti0) and ti0.value == "71.84", f"value={ti0.value if ti0 else None}")
    if s and ti:
        s_ev, ti_ev = s.evidence(), ti.evidence()
        check("ToMe 子表绑定正确", "DeiT-S" in s_ev["model"].value and "DeiT-Ti" in ti_ev["model"].value,
              f"S={s_ev['model'].value}, Ti={ti_ev['model'].value}")
        check("ToMe 指标为裸 acc", normalize_source_text(s_ev["metric"].value) == "acc" and normalize_source_text(ti_ev["metric"].value) == "acc")
    check("ToMe 来源过滤保留 value/model/metric/dataset", {"value", "model", "metric", "dataset"} <= set(s_fields.keys()), f"keys={sorted(s_fields)}")
    for label, model, table, metric, qualifier in [
        ("错子表 DeiT-S -> 11(b)", "DeiT-S", "Table 11(b)", "top-1 accuracy", "r=13, ImageNet-1K"),
        ("错子表 DeiT-Ti -> 11(a)", "DeiT-Ti", "Table 11(a)", "top-1 accuracy", "r=13, ImageNet-1K"),
        ("错模型 DeiT-B", "DeiT-B", "Table 11", "top-1 accuracy", "r=13, ImageNet-1K"),
        ("Top-5 拒绝", "DeiT-S", "Table 11", "top-5 accuracy", "r=13, ImageNet-1K"),
        ("不存在的 r=17", "DeiT-S", "Table 11", "top-1 accuracy", "r=17, ImageNet-1K"),
    ]:
        _, rejected, _ = locate(tome, metric, model, table, qualifier)
        check(f"ToMe 拒绝：{label}", rejected is None, f"value={rejected.value if rejected else None}")

    print("\n== ViT Table 5 矩阵表定位与来源过滤 ==")
    _, v, v_fields = locate(
        vit, "top-1 accuracy", "ViT-B/16", "Table 5",
        "pretrained ImageNet-21k, evaluation ImageNet",
    )
    check("ViT-B/16 Table 5 -> 83.97", bool(v) and v.value == "83.97", f"value={v.value if v else None}")
    check("ViT 来源过滤保留全部字段", set(v_fields) == {"value", "model", "metric", "dataset", "training", "unit"},
          f"keys={sorted(v_fields)}")
    if v:
        ev = v.evidence()
        check("ViT 指标/单位未被 Im- 行尾误删",
              normalize_source_text(ev["metric"].value) == "top1 accuracy" and ev["unit"].value == "%",
              f"metric={ev['metric'].value!r}, unit={ev['unit'].value!r}, training={ev['training'].value!r}")
        check("ViT 模型列与训练分组绑定", ev["model"].value == "ViT-B/16" and ev["training"].value == "ImageNet-21k")
    _, b32, _ = locate(vit, "top-1 accuracy", "ViT-B/32", "Table 5", "pretrained ImageNet-21k, evaluation ImageNet")
    check("ViT-B/32 取到独立列值 81.28", bool(b32) and b32.value == "81.28", f"value={b32.value if b32 else None}")
    for label, metric, model, table, qualifier in [
        ("错表 Table 6", "top-1 accuracy", "ViT-B/16", "Table 6", "pretrained ImageNet-21k, evaluation ImageNet"),
        ("错预训练限定", "top-1 accuracy", "ViT-B/16", "Table 5", "pretrained ImageNet-1k, evaluation ImageNet"),
        ("Top-5 拒绝", "top-5 accuracy", "ViT-B/16", "Table 5", "pretrained ImageNet-21k, evaluation ImageNet"),
    ]:
        _, rejected, _ = locate(vit, metric, model, table, qualifier)
        check(f"ViT 拒绝：{label}", rejected is None, f"value={rejected.value if rejected else None}")

    print("\n== MambaOut 目标约束 ==")
    mamba = load_chunks(papers / "MambaOut-CVPR2025.pdf")
    for label, metric, qualifier in [
        ("Top-1 Error", "top-1 error", "ImageNet, 224x224"),
        ("288×288", "top-1 accuracy", "ImageNet, 288x288"),
        ("CIFAR-10", "top-1 accuracy", "CIFAR-10, 224x224"),
    ]:
        _, rejected, _ = locate(mamba, metric, "MambaOut-Tiny", "Table 1", qualifier)
        check(f"MambaOut 拒绝：{label}", rejected is None, f"value={rejected.value if rejected else None}")
    check("Table 1(b) 不提取多行", extract_table_rows(
        mamba, "top-1 accuracy", "Table 1(b)", "ImageNet, 224x224",
    ) == [])

    print("\n== 来源摘录规范化 ==")
    check("PDF 行尾 Im- 可核实",
          source_contains_excerpt("when pre-trained on Im-\nageNet, ImageNet-21k", "when pre-trained on Im-"))
    check("PDF 行尾 dif- 可核实",
          source_contains_excerpt("comparison for dif-\nferent networks", "comparison for dif-"))
    fabricated_source = {"chunks": [{"id": 1, "content": "ImageNet results are reported."}]}
    check("伪造数值不通过来源检查",
          _verified_fields(fabricated_source, {
              "value": Evidence("99.9%", "ImageNet results are reported", 1),
          }) == {})
    check("摘录中的数值可通过来源检查",
          set(_verified_fields({
              "chunks": [{"id": 1, "content": "MambaOut-Tiny Conv 27 4.5 82.7"}],
          }, {
              "value": Evidence("82.7", "MambaOut-Tiny Conv 27 4.5 82.7", 1),
          })) == {"value"})

    print("\n== 四级条件判断与数值差值 ==")
    comparable = assess_comparability(compared(value="82.742%"))
    check("完全一致 -> comparable", comparable["status"] == "comparable" and comparable["reasons"] == [],
          f"status={comparable['status']}, delta={comparable['numeric']['delta']}")
    check("差值为运行减论文并保留精度",
          comparable["numeric"]["delta"] == "+0.042"
          and comparable["numeric"]["delta_unit"] == "percentage_points"
          and comparable["numeric"]["mode"] == "direct",
          str(comparable["numeric"]))
    check("论文一位小数提示舍入影响", "舍入" in comparable["numeric"]["note"])

    questionable = assess_comparability(compared(version="ILSVRC-2012"))
    check("只缺普通版本 -> questionable",
          questionable["status"] == "questionable"
          and [(r["field"], r["kind"]) for r in questionable["reasons"]] == [("version", "uncertain")],
          f"status={questionable['status']}, reasons={questionable['reasons']}")
    check("questionable 仅显示参考差值",
          questionable["numeric"]["mode"] == "reference" and questionable["numeric"]["delta"] is not None,
          f"mode={questionable['numeric']['mode']}")

    needed = assess_comparability(compared(version="ILSVRC-2012"), require_version=True)
    check("要求特定版本却缺失 -> insufficient",
          needed["status"] == "insufficient"
          and any(r["field"] == "version" and r["kind"] == "missing" for r in needed["reasons"]),
          f"status={needed['status']}, reasons={needed['reasons']}")
    check("insufficient 不显示差值",
          needed["numeric"]["mode"] == "none" and needed["numeric"]["delta"] is None)

    missing_version = assess_comparability(compared(), require_version=True)
    check("指定版本但两侧未报告 -> insufficient",
          missing_version["status"] == "insufficient"
          and any(r["field"] == "version" for r in missing_version["reasons"]),
          f"status={missing_version['status']}")

    conflict = assess_comparability(compared(preprocessing="288x288", value="83.452%"))
    check("已核实分辨率冲突 -> conflict",
          conflict["status"] == "conflict"
          and any(r["field"] == "preprocessing" and r["kind"] == "conflict" for r in conflict["reasons"]),
          f"status={conflict['status']}, reasons={conflict['reasons']}")
    check("conflict 并列原值但不作直接差值",
          conflict["numeric"]["paper_value"] == "82.7%"
          and conflict["numeric"]["run_value"] == "83.452%"
          and conflict["numeric"]["mode"] == "none"
          and conflict["numeric"]["delta"] is None,
          str(conflict["numeric"]))

    equal_split = assess_comparability(compared(split="test", value="82.7%"))
    check("相同分数不掩盖划分冲突 -> conflict",
          equal_split["status"] == "conflict"
          and any(r["field"] == "split" for r in equal_split["reasons"]),
          f"status={equal_split['status']}")

    target_missing = assess_comparability(compared(), target_missing=True)
    check("目标未定位 -> insufficient",
          target_missing["status"] == "insufficient"
          and any(r["field"] == "value" and r["kind"] == "missing" for r in target_missing["reasons"]),
          f"status={target_missing['status']}")

    print(f"\n总计失败项：{len(failures)}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
