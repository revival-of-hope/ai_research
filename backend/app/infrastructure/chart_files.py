"""Local storage and PDF rendering for chart comparison evidence."""

from __future__ import annotations

import secrets
from pathlib import Path


class LocalChartFiles:
    def __init__(self, root: Path):
        self.root = (Path(root) / "comparison-charts").resolve()

    def _chart_dir(self, comparison_id: int) -> Path:
        directory = (self.root / str(comparison_id)).resolve()
        if not directory.is_relative_to(self.root):
            raise ValueError("图表文件路径无效")
        return directory

    def _safe_file(self, comparison_id: int, stored_name: str) -> Path:
        clean = Path(stored_name.replace("\\", "/")).name
        if clean != stored_name or not clean:
            raise ValueError("图表文件名无效")
        directory = self._chart_dir(comparison_id)
        path = (directory / clean).resolve()
        if not path.is_relative_to(directory):
            raise ValueError("图表文件路径无效")
        return path

    def _open_pdf(self, path: Path, page_number: int):
        import fitz

        if Path(path).suffix.lower() != ".pdf":
            raise ValueError("论文资料不是可预览的 PDF")
        try:
            document = fitz.open(path)
        except Exception as error:
            raise ValueError("无法读取论文 PDF") from error
        if page_number < 1 or page_number > len(document):
            document.close()
            raise ValueError(f"页码超出范围（1–{len(document)}）")
        return document

    def render_pdf_page(self, path: Path, page_number: int) -> bytes:
        import fitz

        document = self._open_pdf(path, page_number)
        try:
            page = document[page_number - 1]
            pixmap = page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5), alpha=False)
            return pixmap.tobytes("png")
        except Exception as error:
            raise ValueError("无法渲染该 PDF 页面") from error
        finally:
            document.close()

    def validate_pdf_page(self, path: Path, page_number: int) -> None:
        document = self._open_pdf(path, page_number)
        document.close()

    def save_image(
        self, comparison_id: int, filename: str, content_type: str, data: bytes,
    ) -> dict:
        clean = Path(filename.replace("\\", "/")).name[:255]
        suffix = Path(clean).suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg"}:
            raise ValueError("运行侧图片仅支持 PNG 或 JPG")
        if content_type not in {"image/png", "image/jpeg"}:
            raise ValueError("运行侧图片类型无效")
        if not data or len(data) > 5 * 1024 * 1024:
            raise ValueError("运行侧图片必须小于 5 MB")
        is_png = data.startswith(b"\x89PNG\r\n\x1a\n")
        is_jpeg = data.startswith(b"\xff\xd8\xff")
        if (suffix == ".png" and not is_png) or (suffix in {".jpg", ".jpeg"} and not is_jpeg):
            raise ValueError("图片内容与文件类型不一致")
        directory = self._chart_dir(comparison_id)
        directory.mkdir(parents=True, exist_ok=True)
        stored_name = f"{secrets.token_hex(16)}{suffix}"
        (directory / stored_name).write_bytes(data)
        return {"filename": clean, "stored_name": stored_name}

    def read_image(self, comparison_id: int, stored_name: str) -> tuple[bytes, str]:
        path = self._safe_file(comparison_id, stored_name)
        if not path.is_file():
            raise ValueError("运行侧图片文件已不存在")
        media_type = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
        return path.read_bytes(), media_type

    def validate_saved_image(self, comparison_id: int, stored_name: str) -> None:
        path = self._safe_file(comparison_id, stored_name)
        if not path.is_file():
            raise ValueError("运行侧图片文件不存在")
