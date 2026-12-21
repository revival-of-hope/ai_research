"""Public contract checks for deterministic paper target location."""

from app.domain.comparison import normalize_source_text
from app.domain.paper_target import (
    evidence_location,
    extract_table_rows,
    locate_paper_result,
    normalize_object_label,
    parse_table_label,
    rank_paper_chunks,
    table_reference_tokens,
)

CONVNEXT_19 = """\
model image
size #param. FLOPs throughput
(image / s)
IN-1K
top-1 acc.
ImageNet-1K trained models
• RegNetY -16G [54] 224 2 84M 16.0G 334.7 82.9
• EffNet-B7 [71] 600 2 66M 37.0G 55.1 84.3
• EffNetV2-L [72] 480 2 120M 53.0G 83.7 85.7
 DeiT-S [73] 224 2 22M 4.6G 978.5 79.8
 DeiT-B [73] 224 2 87M 17.6G 302.1 81.8
 Swin-T 224 2 28M 4.5G 757.9 81.3
• ConvNeXt-T 2242 29M 4.5G 774.7 82.1
 Swin-S 224 2 50M 8.7G 436.7 83.0
• ConvNeXt-S 2242 50M 8.7G 447.1 83.1
ImageNet-22K pre-trained models
• R-101x3 [39] 384 2 388M 204.6G - 84.4
• EffNetV2-L [72] 480 2 120M 53.0G 83.7 86.8
• ConvNeXt-T 2242 29M 4.5G 774.7 82.9
"""

CONVNEXT_20 = """\
6.8
• EffNetV2-XL [72] 480 2 208M 94.0G 56.5 87.3
• ConvNeXt-T 2242 29M 4.5G 774.7 82.9
• ConvNeXt-T 3842 29M 13.1G 282.8 84.1
• ConvNeXt-S 2242 50M 8.7G 447.1 84.6
• ConvNeXt-S 3842 50M 25.5G 163.5 85.8
Table 1. Classiﬁcation accuracy on ImageNet-1K. Similar to
Transformers, ConvNeXt also shows promising scaling behavior
"""

SWIN_15 = """\
similar complexities: +1.5% for Swin-T (81.3%) over
DeiT-S (79.8%) using 224 2 input, and +1.5%/1.4% for
Swin-B (83.3%/84.5%) over DeiT-B (81.8%/83.1%) using
2242/3842 input, respectively.
"""

SWIN_16 = """\
Swin-B obtains 86.4% top-1 accuracy, which is 2.4% higher
than that of ViT with similar inference throughput (84.7
vs. 85.9 images/sec) and slightly lower FLOPs (47.0G vs.
55.4G). The larger Swin-L model achieves 87.3% top-1 ac-
curacy, +0.9% better than that of the Swin-B model.
(a) Regular ImageNet-1K trained models
method image
size #param. FLOPs throughput
(image / s)
ImageNet
top-1 acc.
RegNetY-4G [44] 2242 21M 4.0G 1156.7 80.0
Swin-T 2242 29M 4.5G 755.2 81.3
Swin-S 2242 50M 8.7G 436.9 83.0
Swin-B 224 2 88M 15.4G 278.1 83.5
Swin-B 384 2 88M 47.0G 84.7 84.5
(b) ImageNet-22K pre-trained models
method image
size #param. FLOPs throughput
(image / s)
ImageNet
top-1 acc.
Swin-B 224 2 88M 15.4G 278.1 85.2
Swin-B 384 2 88M 47.0G 84.7 86.4
Swin-L 384 2 197M 103.9G 42.1 87.3
Table 1. Comparison of different backbones on ImageNet-1K clas-
siﬁcation. Throughput is measured using the GitHub repository
"""

SWIN_17 = """\
Swin-B 384 2 88M 47.0G 84.7 86.4
Swin-L 384 2 197M 103.9G 42.1 87.3
Table 1. Comparison of different backbones on ImageNet-1K clas-
siﬁcation. Throughput is measured using the GitHub repository
"""

EFFNET_13 = """\
Table 2. EfﬁcientNet Performance Results on ImageNet (Russakovsky et al., 2015). All EfﬁcientNet models are scaled from our
baseline EfﬁcientNet-B0 using different compound coefﬁcientφ in Equation 3. ConvNets with similar top-1/top-5 accuracy are grouped
"""

EFFNET_14 = """\
015). All EfﬁcientNet models are scaled from our
baseline EfﬁcientNet-B0 using different compound coefﬁcientφ in Equation 3. ConvNets with similar top-1/top-5 accuracy are grouped
together for efﬁciency comparison. Our scaled EfﬁcientNet models consistently reduce parameters and FLOPS by an order of magnitude
(up to 8.4x parameter reduction and up to 16x FLOPS reduction) than existing ConvNets.
Model Top-1 Acc. Top-5 Acc. #Params Ratio-to-EfﬁcientNet #FLOPS Ratio-to-EfﬁcientNet
EfﬁcientNet-B0 76.3% 93.2% 5.3M 1x 0.39B 1x
ResNet-50 (He et al., 2016) 76.0% 93.0% 26M 4.9x 4.1B 11x
DenseNet-169 (Huang et al., 2017) 76.2% 93.2% 14M 2.6x 3.5B 8.9x
EfﬁcientNet-B7 84.4% 97.1% 66M 1x 37B 1x
GPipe (Huang et al., 2018) 84.3% 97.0% 557M 8.4x - -
We omit ensemble and multi-crop models (Hu et al., 2018), or models pretrained on 3.5B Instagram images.
"""

MOBILENET_16 = """\
Network Top 1 Params MAdds CPU
MobileNetV1 70.6 4.2M 575M 113ms
ShufﬂeNet (1.5) 71.5 3.4M 292M -
ShufﬂeNet (x2) 73.7 5.4M 524M -
NasNet-A 74.0 5.3M 564M 183ms
MobileNetV2 72.0 3.4M 300M 75ms
MobileNetV2 (1.4) 74.7 6.9M 585M 143ms
Table 4: Performance on ImageNet, comparison for dif-
ferent networks. As is common practice for ops, we
"""


MAMBAOUT_TABLE_1 = """\
Model
Token
Mixing
Type
Param
(M)
Test@2242
MAC
(G)
Acc
(%)
MambaOut-Femto Conv 7 1.2 78.9
MambaOut-Tiny Conv 27 4.5 82.7
Model
Token
Mixing
Type
Param
(M)
Test@2242
MAC
(G)
Acc
(%)
MambaOut-Small Conv 48 9.0 84.1
MambaOut-Base Conv 85 15.8 84.2
Table 1. Performance of models on ImageNet at the resolution of 2242.
"""

MAMBAOUT_TABLE_2 = """\
Backbone Token
Mixing Type
Param
(M)
MAC
(G)
Mask R-CNN 1x schedule
ConvNeXt-T Conv 48 262 44.2 66.6 48.3 40.1 63.3 42.8
MambaOut-Tiny Conv 43 262 45.1 67.3 49.6 41.0 64.1 44.1
Table 2. Performance of object detection and instance segmentation on COCO.
"""

TOME_TABLE_11 = """\
[PDF table panel]
r acc drop gflops speedup
0 79.96 - 4.61 -
13 79.42 -0.54 2.71 1.70x
(a) DeiT-S. We include the gray result to compare against token pruning methods.
Table 11: Full DeiT Results. Results from running a standard 300 epoch DeiT-S and DeiT-Ti
run with the official codebase on ImageNet-1k.
[PDF table panel]
r acc drop gflops speedup
0 71.84 - 1.26 -
13 71.27 -0.57 0.74 1.71x
(b) DeiT-Ti. We omit DeiT-Ti results from the main paper.
Table 11: Full DeiT Results. Results from running a standard 300 epoch DeiT-S and DeiT-Ti
run with the official codebase on ImageNet-1k.
"""


def _convnext_chunks():
    return [(100019, CONVNEXT_19), (100020, CONVNEXT_20)]


def _swin_chunks():
    return [
        (100015, SWIN_15),
        (100016, SWIN_16),
        (100017, SWIN_17),
    ]


def _efficientnet_chunks():
    return [(100013, EFFNET_13), (100014, EFFNET_14)]


def _mobilenet_chunks():
    return [(100016, MOBILENET_16)]


def _mambaout_chunks():
    return [(200001, MAMBAOUT_TABLE_1), (200002, MAMBAOUT_TABLE_2)]


def _tome_chunks():
    return [(300011, TOME_TABLE_11)]


def test_convnext_selects_one_group_and_distinguishes_resolution():
    chunks = _convnext_chunks()
    args = (chunks, "top-1 accuracy", "ConvNeXt-T", "Table 1")
    upper = locate_paper_result(*args, "upper group, ImageNet-1K-trained, 224x224")
    lower = locate_paper_result(*args, "ImageNet-22K pre-trained, 224x224")
    large = locate_paper_result(*args, "ImageNet-22K pre-trained, 384x384")
    assert upper is not None and lower is not None and large is not None
    assert (upper.value, lower.value, large.value) == ("82.1", "82.9", "84.1")
    assert upper.unit is None
    assert upper.evidence()["training"].value == "ImageNet-1K trained models"
    assert upper.evidence()["metric"].value == "top-1 acc."
    assert locate_paper_result(*args) is None
    assert locate_paper_result(*args, selected_row=(upper.chunk_id, upper.excerpt)) == upper
    assert locate_paper_result(
        *args, "ImageNet-1K-trained, 224x224", selected_row=(lower.chunk_id, lower.excerpt),
    ) is None


def test_swin_value_and_metric_use_the_table_instead_of_other_model_prose():
    result = locate_paper_result(
        _swin_chunks(), "top-1 accuracy", "Swin-T", "Table 1", "224x224 single-crop validation",
    )
    assert result is not None
    assert result.value == "81.3"
    assert result.unit is None
    assert result.chunk_id == 100016
    assert "Swin-T" in result.excerpt
    assert "Swin-B" not in result.evidence()["metric"].excerpt


def test_efficientnet_requires_the_table_and_binds_both_columns():
    chunks = _efficientnet_chunks()
    top1 = locate_paper_result(chunks, "top-1 accuracy", "EfficientNet-B0", "Table 2")
    top5 = locate_paper_result(chunks, "top-5 accuracy", "EfficientNet-B0", "Table 2")
    assert top1 is not None and top5 is not None
    assert (top1.value, top5.value) == ("76.3%", "93.2%")
    assert top1.unit == "%"
    assert top1.chunk_id == 100014
    assert locate_paper_result(chunks[-1:], "top-1 accuracy", "EfficientNet-B0", "Table 2") is None


def test_mobilenet_matches_the_bare_column_without_borrowing_its_unit():
    result = locate_paper_result(
        _mobilenet_chunks(), "top-1 accuracy", "MobileNetV2", "Table 4", "width multiplier 1.0",
    )
    assert result is not None
    assert result.value == "72.0"
    assert result.unit is None
    assert normalize_source_text(result.evidence()["metric"].value) == "top 1"


def test_rank_respects_budget_and_keeps_the_following_caption():
    chunks = [(i, "Other datasets and experiments.") for i in range(12)] + _convnext_chunks()
    result = rank_paper_chunks(
        chunks, "top-1 accuracy", "ConvNeXt-T", "Table 1", "ImageNet-1K-trained", limit=3,
    )
    assert len(result) == 3
    assert {100019, 100020} <= {chunk_id for chunk_id, _ in result}


def test_mambaout_multiline_and_repeated_headers_bind_the_224_accuracy_column():
    chunks = _mambaout_chunks()
    expected = {
        "MambaOut-Femto": "78.9",
        "MambaOut-Tiny": "82.7",
        "MambaOut-Small": "84.1",
        "MambaOut-Base": "84.2",
    }
    for model, value in expected.items():
        result = locate_paper_result(
            chunks, "top-1 accuracy", model, "Table 1", "ImageNet, 224x224",
        )
        assert result is not None
        assert result.value == value
        assert result.unit == "%"
        assert normalize_source_text(result.evidence()["metric"].value) == "acc"
        assert result.evidence()["preprocessing"].value == "2242"


def test_mambaout_table_2_and_top_5_do_not_borrow_table_1_accuracy():
    chunks = _mambaout_chunks()
    assert locate_paper_result(
        chunks, "top-1 accuracy", "MambaOut-Tiny", "Table 2", "ImageNet, 224x224",
    ) is None
    assert locate_paper_result(
        chunks, "top-5 accuracy", "MambaOut-Tiny", "Table 1", "ImageNet, 224x224",
    ) is None


def test_mambaout_rejects_error_wrong_resolution_and_wrong_dataset():
    chunks = _mambaout_chunks()
    for metric, table, qualifier in [
        ("top-1 error", "Table 1", "ImageNet, 224x224"),
        ("top-1 accuracy", "Table 1", "ImageNet, 288x288"),
        ("top-1 accuracy", "Table 1", "CIFAR-10, 224x224"),
    ]:
        assert locate_paper_result(
            chunks, metric, "MambaOut-Tiny", table, qualifier,
        ) is None
        assert extract_table_rows(
            chunks, metric, table, qualifier,
        ) == []
    assert extract_table_rows(
        chunks, "top-1 accuracy", "Table 1(b)", "ImageNet, 224x224",
    ) == []


def test_bare_acc_uses_only_an_explicit_same_table_top_n_definition():
    bare = [(200010, """\
Model
Token
Mixing
Type
Param
(M)
Test@2242
MAC
(G)
Acc
(%)
MambaOut-Tiny Conv 27 4.5 82.7
Table 1. Performance of models on ImageNet at the resolution of 2242.
""")]
    candidate = locate_paper_result(
        bare, "top-1 accuracy", "MambaOut-Tiny", "Table 1", "ImageNet, 224x224",
    )
    assert candidate is not None
    assert candidate.value == "82.7"
    assert normalize_source_text(candidate.evidence()["metric"].value) == "acc"

    explicit = [(200011, """\
Model
Token
Mixing
Type
Param
(M)
Test@2242
MAC
(G)
Acc
(%)
MambaOut-Tiny Conv 27 4.5 82.7
Table 1. ImageNet Top-1 Accuracy (%) at 224x224.
""")]
    bound = locate_paper_result(
        explicit, "top-1 accuracy", "MambaOut-Tiny", "Table 1", "ImageNet, 224x224",
    )
    assert bound is not None
    assert bound.value == "82.7"
    assert normalize_source_text(bound.evidence()["metric"].value) == "top-1 accuracy"


def test_bare_acc_can_use_a_same_paper_imagenet_top1_figure_label_as_context():
    table = [(200010, """\
Model
Token
Mixing
Type
Param
(M)
Test@2242
MAC
(G)
Acc
(%)
MambaOut-Tiny Conv 27 4.5 82.7
Table 1. Performance of models on ImageNet at the resolution of 2242.
""")]
    figure = [(200001, "86ImageNet T op-1 Accuracy (%)20M 40M 80M")]
    bound = locate_paper_result(
        table, "top-1 accuracy", "MambaOut-Tiny", "Table 1", "ImageNet, 224x224",
        metric_context=table + figure,
    )
    assert bound is not None
    assert bound.value == "82.7"
    assert normalize_source_text(bound.evidence()["metric"].value) == "top-1 accuracy"
    assert bound.evidence()["metric"].chunk_id == 200001


def test_tome_panel_requires_model_subtable_r_and_requested_metric():
    chunks = _tome_chunks()
    s = locate_paper_result(
        chunks, "top-1 accuracy", "DeiT-S", "Table 11(a)", "r=13, ImageNet-1K",
    )
    ti = locate_paper_result(
        chunks, "top-1 accuracy", "DeiT-Ti", "Table 11(b)", "r=13, ImageNet-1K",
    )
    baseline = locate_paper_result(
        chunks, "top-1 accuracy", "DeiT-S", "Table 11(a)", "r=0, ImageNet-1K",
    )
    assert s is not None and ti is not None and baseline is not None
    assert (s.value, ti.value, baseline.value) == ("79.42", "71.27", "79.96")
    assert normalize_source_text(s.evidence()["metric"].value) == "acc"
    assert normalize_source_text(ti.evidence()["metric"].value) == "acc"


def test_tome_panel_rejects_wrong_model_panel_metric_and_r():
    chunks = _tome_chunks()
    args = ("top-1 accuracy",)
    assert locate_paper_result(
        chunks, *args, "DeiT-S", "Table 11(b)", "r=13, ImageNet-1K",
    ) is None
    assert locate_paper_result(
        chunks, *args, "DeiT-Ti", "Table 11(a)", "r=13, ImageNet-1K",
    ) is None
    assert locate_paper_result(
        chunks, *args, "DeiT-B", "Table 11(a)", "r=13, ImageNet-1K",
    ) is None
    assert locate_paper_result(
        chunks, "top-5 accuracy", "DeiT-S", "Table 11(a)", "r=13, ImageNet-1K",
    ) is None
    assert locate_paper_result(
        chunks, *args, "DeiT-S", "Table 11(a)", "r=17, ImageNet-1K",
    ) is None


def test_extract_table_rows_keeps_mac_and_accuracy_columns_for_chart_pairing():
    rows = extract_table_rows(
        _mambaout_chunks(), "top-1 accuracy", "Table 1", "ImageNet, 224x224",
    )
    by_model = {row["model"]: row for row in rows}
    assert {model: (row["x"], row["value"], row["raw_value"]) for model, row in by_model.items() if model.startswith("MambaOut")} == {
        "MambaOut-Femto": (1.2, 78.9, "78.9"),
        "MambaOut-Tiny": (4.5, 82.7, "82.7"),
        "MambaOut-Small": (9.0, 84.1, "84.1"),
        "MambaOut-Base": (15.8, 84.2, "84.2"),
    }
    assert extract_table_rows(
        _mambaout_chunks(), "top-1 accuracy", "Table 2", "ImageNet, 224x224",
    ) == []


def test_table_labels_keep_letter_roman_prefix_and_subtable_identity():
    assert parse_table_label("Table C") == ("c", None)
    assert parse_table_label("Table B") == ("b", None)
    assert parse_table_label("Table VII") == ("vii", None)
    assert parse_table_label("Table VIII") == ("viii", None)
    assert parse_table_label("Table A.1") == ("a.1", None)
    assert parse_table_label("Table S1") == ("s1", None)
    assert parse_table_label("Table 1(b)") == ("1", "(b)")
    assert normalize_object_label("Figure S1") == "figure s1"
    assert table_reference_tokens("Compare Table VII/VIII and Table C/B") == {
        "vii", "viii", "c", "b",
    }
    assert table_reference_tokens("Table of Contents") == set()


def test_letter_and_roman_tables_are_not_matched_to_other_numbers():
    appendix = [(
        1,
        (
            "Table C. Detection results on COCO val2017.\n"
            "Model Top-1 Acc.\n"
            "RT-DETR-R50 conv 55.3%\n"
        ),
    )]
    roman = [(
        2,
        (
            "Table VII. Segmentation results.\n"
            "Model Top-1 Acc.\n"
            "Mask2Former ssm 71.4%\n"
        ),
    )]
    assert locate_paper_result(
        appendix, "top-1 accuracy", "RT-DETR-R50", "Table C",
    ).value == "55.3%"
    assert locate_paper_result(
        appendix, "top-1 accuracy", "RT-DETR-R50", "Table B",
    ) is None
    assert locate_paper_result(
        roman, "top-1 accuracy", "Mask2Former", "Table VIII",
    ) is None
    assert locate_paper_result(
        roman, "top-1 accuracy", "Mask2Former", "Table VII",
    ).value == "71.4%"


def test_location_does_not_borrow_neighbouring_caption_or_appendix_section():
    chunks = [
        {
            "id": 10, "ordinal": 10, "document_id": 1,
            "content": "Appendix B\nTable 26. Previous experiment.\n",
        },
        {
            "id": 11, "ordinal": 11, "document_id": 1,
            "content": "PaLM 540B 43.0\n",
        },
        {
            "id": 12, "ordinal": 12, "document_id": 1,
            "content": "Table 27. Current experiment.\nMore rows.\n",
        },
    ]
    assert evidence_location(chunks, 11) == {}
    same_chunk = [{
        "id": 20, "ordinal": 1, "document_id": 1,
        "content": "Appendix D\nTable 27. Current experiment.\nPaLM 540B 43.0\n",
    }]
    assert evidence_location(same_chunk, 20) == {"table": "table 27"}
    ambiguous_captions = [{
        "id": 30, "ordinal": 1, "document_id": 1,
        "content": (
            "Table B. Previous experiment.\n"
            "PaLM 540B 43.0\n"
            "Table 27. Current experiment.\n"
        ),
    }]
    assert evidence_location(ambiguous_captions, 30) == {}
