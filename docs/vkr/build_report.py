"""Build the CampoView thesis fragment; never touches the app or its database."""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from xml.sax.saxutils import escape

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Mm, Pt, RGBColor
from PIL import Image, ImageDraw, ImageFont
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_JUSTIFY, TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, CondPageBreak, Frame, Image as PDFImage, KeepTogether,
    PageBreak, PageTemplate, Paragraph, Spacer, Table, TableStyle,
)
import pymupdf

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "docs/vkr/CHAPTERS-1-2.md"
OUT = ROOT / "generated-artifacts/vkr"
FIG = OUT / "figures"
BASE = "CampoView_VKR_Chapters_1-2_Revised"
SANS = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
def serif_path(style):
    candidates = Path("/nix/store").glob(f"*-liberation-fonts-*/share/fonts/truetype/LiberationSerif-{style}.ttf")
    return str(next(candidates, Path(f"/usr/share/fonts/truetype/dejavu/DejaVuSerif{'-Bold' if style == 'Bold' else ''}.ttf")))


SERIF = serif_path("Regular")
BOLD = serif_path("Bold")


class Diagram:
    def __init__(self, height):
        self.im = Image.new("RGB", (1200, height), "white")
        self.d = ImageDraw.Draw(self.im)

    def text(self, xy, value, size=27, anchor="mm"):
        self.d.multiline_text(
            xy, value, fill="#111111", font=ImageFont.truetype(SANS, size),
            anchor=anchor, align="center", spacing=9,
        )

    def box(self, rect, value, size=28, fill="#f4f4f4"):
        self.d.rounded_rectangle(rect, radius=12, fill=fill, outline="#222222", width=3)
        self.text(((rect[0]+rect[2])/2, (rect[1]+rect[3])/2), value, size)

    def arrow(self, points, label="", label_xy=None, size=24):
        self.d.line(points, fill="#222222", width=3, joint="curve")
        a, b = points[-2], points[-1]
        dx, dy = b[0]-a[0], b[1]-a[1]
        length = (dx*dx+dy*dy)**0.5
        ux, uy = dx/length, dy/length
        self.d.polygon([
            b, (b[0]-16*ux+7*uy, b[1]-16*uy-7*ux),
            (b[0]-16*ux-7*uy, b[1]-16*uy+7*ux),
        ], fill="#222222")
        if label:
            xy = label_xy or ((a[0]+b[0])/2, (a[1]+b[1])/2-23)
            font = ImageFont.truetype(SANS, size)
            bounds = self.d.multiline_textbbox(xy, label, font=font, anchor="mm", align="center", spacing=9)
            self.d.rectangle((bounds[0]-5, bounds[1]-3, bounds[2]+5, bounds[3]+3), fill="white")
            self.text(xy, label, size)

    def save(self, name):
        self.im.save(FIG / name, dpi=(185, 185), optimize=True)


def make_figures():
    x = Diagram(590)
    for rect, label in [
        ((30, 35, 370, 190), "1. Бриф\nЦель, эмоция, оффер"),
        ((430, 35, 770, 190), "2. Проект кампании\nОбращения и механики"),
        ((830, 35, 1170, 190), "3. Проверка\nПравила и модель"),
        ((830, 290, 1170, 445), "4. Согласование\nРешения пользователя"),
        ((430, 290, 770, 445), "5. Уточнения\nВарианты по запросу"),
        ((30, 290, 370, 445), "6. Выпуск и экспорт\nВыбранная редакция"),
    ]:
        x.box(rect, label, 27)
    for points in [
        [(370, 112), (430, 112)], [(770, 112), (830, 112)],
        [(1000, 190), (1000, 290)], [(830, 367), (770, 367)],
        [(430, 367), (370, 367)],
    ]:
        x.arrow(points)
    x.text((600, 520), "Уточнения и альтернативы — при необходимости.\nИзменённая редакция проходит проверку повторно.", 27)
    x.save("author-flow.png")

    x = Diagram(790)
    x.box((270, 25, 930, 180), "Автор / участник\nБраузер: React + Next.js", 32)
    x.box((150, 275, 1050, 465), "Сервер API: Node.js + NestJS\nAccount · Campaign · Audience · Content\nAssistant · Game · Export", 31)
    x.box((20, 575, 365, 735), "Система организации\nКонтакты, отбор,\nрассылка и покупки", 27)
    x.box((435, 575, 765, 735), "PostgreSQL\nКампании и результаты\nДоступ через Prisma", 27)
    x.box((835, 575, 1180, 735), "OpenAI API\nКонтекст без участников\nПроект и проверка", 27)
    x.arrow([(600, 180), (600, 275)], "HTTPS / JSON", (795, 225), 26)
    x.arrow([(600, 465), (600, 575)], "SQL", (645, 515), 25)
    x.arrow([(930, 465), (1007, 575)], "HTTPS", (1090, 515), 25)
    x.arrow([(192, 575), (270, 465)], "ID / файлы / API", (130, 515), 24)
    x.save("architecture.png")

    x = Diagram(900)
    boxes = [
        ((20, 20, 360, 150), "author_account\nУчётная запись"),
        ((430, 20, 770, 150), "campaign\nПроект, статус, версия"),
        ((840, 20, 1180, 150), "api_key\nЧтение результатов"),
        ((20, 240, 360, 370), "segment\nСегмент аудитории"),
        ((430, 240, 770, 370), "material\nВариант Email / SMS"),
        ((840, 240, 1180, 370), "asset\nИзображение"),
        ((20, 460, 360, 590), "participant\nID и игровая ссылка"),
        ((430, 460, 770, 590), "wheel\nКонфигурация игры"),
        ((840, 460, 1180, 590), "sector\nИсход и вес"),
        ((20, 680, 360, 810), "promo_rule\nПравило выдачи"),
        ((430, 680, 770, 810), "personal_code\nНазначенный код"),
        ((840, 680, 1180, 810), "spin\nИгровая попытка"),
    ]
    # Draw edges first so labels/boxes remain readable at intersections.
    x.arrow([(360, 85), (430, 85)])
    x.text((198, 175), "У проекта 0..1 владельца", 23)
    x.arrow([(770, 85), (840, 85)], "1:N", (805, 61), 23)
    x.arrow([(535, 150), (535, 195), (190, 195), (190, 240)], "1:N", (310, 193), 23)
    x.arrow([(600, 150), (600, 240)], "1:N", (644, 198), 23)
    x.arrow([(190, 370), (190, 460)], "1:N", (232, 414), 23)
    x.arrow([(360, 305), (430, 305)], "1:N", (395, 280), 23)
    x.arrow([(840, 305), (770, 305)], "1:N", (805, 280), 23)
    x.arrow([(770, 525), (840, 525)], "1:N", (805, 500), 23)
    x.arrow([(1010, 590), (1010, 680)], "1:N", (1053, 634), 23)
    x.arrow([(190, 590), (190, 635), (600, 635), (600, 680)], "1:N", (420, 635), 23)
    x.arrow([(360, 745), (430, 745)], "1:N", (395, 720), 23)
    x.arrow([(840, 745), (770, 745)], "1:0..1", (805, 844), 23)
    for rect, label in boxes:
        x.box(rect, label, 27)
    x.text((595, 870), "Служебные сущности и расширение ИИ описаны в разделе 2.4.", 24)
    x.save("data-model.png")

    x = Diagram(1170)
    lanes = [(130, "Автор"), (440, "Интерфейс"), (750, "Сервер API"), (1060, "OpenAI")]
    for pos, label in lanes:
        x.box((pos-115, 15, pos+115, 95), label, 27)
        for y in range(95, 1090, 24):
            x.d.line([(pos, y), (pos, y+12)], fill="#999999", width=2)
    for left, right, y, label in [
        (130, 440, 165, "Отправить бриф"),
        (440, 750, 265, "Задача + revision"),
        (750, 1060, 365, "Комбинированный промпт"),
        (1060, 750, 465, "Проект кампании"),
        (750, 1060, 565, "Бриф + проект на проверку"),
        (1060, 750, 665, "Замечания и риски"),
        (750, 440, 765, "Проект + замечания"),
        (440, 130, 865, "Согласовать / уточнить"),
        (130, 440, 965, "Решение по редакции"),
        (440, 750, 1065, "Применить + revision"),
    ]:
        x.arrow([(left, y), (right, y)], label, ((left+right)/2, y-30), 24)
    x.box((610, 490, 890, 530), "Правила и структура", 21)
    x.text((600, 1135), "Альтернативы — после согласования, по отдельному запросу.", 26)
    x.save("assistant-sequence.png")


def canonical_text(text):
    """Keep source reference IDs stable, but number exports by first citation."""
    body, refs = text.split("# Список использованных источников к главам 1–2", 1)
    entries = {int(m.group(1)): m.group(2).strip() for m in re.finditer(
        r"(?ms)^(\d+)\.\s+(.*?)(?=^\d+\.\s+|\Z)", refs)}
    order = []
    def ids(match):
        value = match.group(1)
        if "–" in value:
            a, b = map(int, value.split("–"))
            return list(range(a, b+1))
        return [int(value)]
    pattern = re.compile(r"\[(\d+(?:–\d+)?)\]")
    for match in pattern.finditer(body):
        for n in ids(match):
            if n not in order:
                order.append(n)
    assert set(order) == set(entries), "Missing or uncited bibliography entry"
    mapping = {old: i+1 for i, old in enumerate(order)}
    def sub(match):
        values = sorted(mapping[n] for n in ids(match))
        if len(values) > 1 and values == list(range(values[0], values[-1]+1)):
            return f"[{values[0]}–{values[-1]}]"
        return "[" + ", ".join(map(str, values)) + "]"
    result = pattern.sub(sub, body)
    result += "# Список использованных источников к главам 1–2\n\n"
    result += "\n\n".join(f"{mapping[n]}. {entries[n]}" for n in order) + "\n"
    return result, mapping


def blocks(text):
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if not line:
            i += 1
            continue
        if line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                row = [x.strip() for x in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r"[:\-\s]+", x) for x in row):
                    rows.append(row)
                i += 1
            yield "table", rows
            continue
        image = re.fullmatch(r"!\[(.+)]\((.+)\)", line)
        if image:
            yield "figure", (image[1], image[2])
        elif line.startswith("# "):
            yield "h1", line[2:]
        elif line.startswith("## "):
            yield "h2", line[3:]
        elif line.startswith("Таблица "):
            yield "caption", line
        else:
            paragraph = [line]
            while i+1 < len(lines) and lines[i+1].strip():
                if lines[i+1].strip().startswith(("#", "|", "![")):
                    break
                i += 1
                paragraph.append(lines[i].strip())
            yield "p", " ".join(paragraph)
        i += 1


def table_widths(rows):
    count = len(rows[0])
    if count == 4:
        ratios = [0.12, 0.18, 0.40, 0.30] if rows[0][0] == "Код" else [0.19, 0.27, 0.27, 0.27]
    elif count == 3:
        ratios = [0.13, 0.43, 0.44] if rows[0][0] == "Код" else [0.23, 0.38, 0.39]
    else:
        ratios = [1/count]*count
    return [165*v for v in ratios]


def docx_file(items):
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.left_margin, sec.right_margin = Mm(30), Mm(15)
    sec.top_margin, sec.bottom_margin = Mm(20), Mm(20)
    sec.footer_distance = Mm(10)
    for name in ["Normal", "Heading 1", "Heading 2", "Caption"]:
        style = doc.styles[name]
        style.font.name = "Times New Roman"
        style.font.size = Pt(14)
        style.font.color.rgb = RGBColor(0, 0, 0)
        style.element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "Times New Roman")
        lang = OxmlElement("w:lang")
        lang.set(qn("w:val"), "ru-RU")
        style.element.get_or_add_rPr().append(lang)
    normal = doc.styles["Normal"].paragraph_format
    normal.line_spacing = 1.5
    normal.first_line_indent = Cm(1.25)
    normal.space_after = Pt(0)
    normal.widow_control = True
    for name in ["Heading 1", "Heading 2"]:
        fmt = doc.styles[name].paragraph_format
        fmt.first_line_indent = Cm(0)
        fmt.space_before = Pt(14)
        fmt.space_after = Pt(10)
        fmt.keep_with_next = True
        doc.styles[name].font.bold = True
    doc.styles["Heading 1"].paragraph_format.page_break_before = True
    doc.styles["Caption"].paragraph_format.first_line_indent = Cm(0)
    doc.styles["Caption"].font.italic = False
    doc.core_properties.title = "CampoView. Первые две главы прикладной ВКР"
    doc.core_properties.subject = "Анализ предметной области и проектирование"
    doc.core_properties.author = "CampoView"
    footer = sec.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.paragraph_format.first_line_indent = Cm(0)
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    footer._p.append(field)
    for kind, value in items:
        if kind in {"h1", "h2"}:
            p = doc.add_heading(value, level=1 if kind == "h1" else 2)
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER if kind == "h1" else WD_ALIGN_PARAGRAPH.LEFT
        elif kind == "figure":
            caption, name = value
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.first_line_indent = Cm(0)
            p.paragraph_format.keep_with_next = True
            p.add_run().add_picture(str(OUT / name), width=Mm(165))
            p = doc.add_paragraph(caption, style="Caption")
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        elif kind == "table":
            widths = table_widths(value)
            t = doc.add_table(rows=0, cols=len(widths), style="Table Grid")
            t.autofit = False
            for col, width in zip(t.columns, widths):
                col.width = Mm(width)
            for index, row in enumerate(value):
                cells = t.add_row().cells
                for cell, content, width in zip(cells, row, widths):
                    cell.width = Mm(width)
                    p = cell.paragraphs[0]
                    p.paragraph_format.first_line_indent = Cm(0)
                    p.paragraph_format.line_spacing = 1
                    p.paragraph_format.space_after = Pt(4)
                    p.paragraph_format.space_before = Pt(4)
                    run = p.add_run(content)
                    run.font.size = Pt(12)
                    run.bold = index == 0
                props = t.rows[-1]._tr.get_or_add_trPr()
                props.append(OxmlElement("w:cantSplit"))
                if index == 0:
                    props.append(OxmlElement("w:tblHeader"))
            doc.add_paragraph().paragraph_format.space_after = Pt(0)
        elif kind == "caption":
            p = doc.add_paragraph(value, style="Caption")
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(8)
        else:
            p = doc.add_paragraph(value)
            p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    path = OUT / f"{BASE}.docx"
    doc.save(path)
    return path


def pdf_file(items):
    pdfmetrics.registerFont(TTFont("CVSerif", SERIF))
    pdfmetrics.registerFont(TTFont("CVSerifBold", BOLD))
    pdfmetrics.registerFontFamily("CVSerif", normal="CVSerif", bold="CVSerifBold", italic="CVSerif", boldItalic="CVSerifBold")
    styles = {
        "p": ParagraphStyle("body", fontName="CVSerif", fontSize=14, leading=21, alignment=TA_JUSTIFY, firstLineIndent=12.5*mm, splitLongWords=1, allowWidows=0, allowOrphans=0),
        "h1": ParagraphStyle("chapter", fontName="CVSerifBold", fontSize=14, leading=21, alignment=TA_CENTER, spaceAfter=14, keepWithNext=True),
        "h2": ParagraphStyle("section", fontName="CVSerifBold", fontSize=14, leading=21, spaceBefore=12, spaceAfter=10, keepWithNext=True),
        "caption": ParagraphStyle("caption", fontName="CVSerif", fontSize=14, leading=19, spaceBefore=9, spaceAfter=7),
        "figcap": ParagraphStyle("figcap", fontName="CVSerif", fontSize=14, leading=19, alignment=TA_CENTER, spaceAfter=10),
        "cell": ParagraphStyle("cell", fontName="CVSerif", fontSize=12, leading=15, alignment=TA_LEFT, splitLongWords=1),
    }
    story = []
    def make_table(value):
        rows = [[Paragraph(("<b>" if i == 0 else "")+escape(c)+("</b>" if i == 0 else ""), styles["cell"]) for c in row] for i, row in enumerate(value)]
        table = Table(rows, colWidths=[w*mm for w in table_widths(value)], repeatRows=1, hAlign="LEFT")
        table.setStyle(TableStyle([
            ("GRID", (0, 0), (-1, -1), 0.5, colors.black),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f0f0f0")),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ]))
        return table
    for pos, (kind, value) in enumerate(items):
        if kind == "h1":
            if story:
                story.append(PageBreak())
            story.append(Paragraph(escape(value), styles["h1"]))
        elif kind == "figure":
            caption, name = value
            path = OUT / name
            w, h = Image.open(path).size
            image = PDFImage(str(path), width=165*mm, height=165*mm*h/w)
            story.append(KeepTogether([image, Paragraph(escape(caption), styles["figcap"])]))
        elif kind == "table":
            story.extend([make_table(value), Spacer(1, 8)])
        elif kind == "caption":
            cap = Paragraph(escape(value), styles["caption"])
            _, height = cap.wrap(165*mm, 10000)
            if pos+1 < len(items) and items[pos+1][0] == "table":
                _, rows_height = make_table(items[pos+1][1][:2]).wrap(165*mm, 10000)
                story.append(CondPageBreak(height+rows_height+20))
            story.append(cap)
        else:
            story.append(Paragraph(escape(value), styles[kind if kind in styles else "p"]))
    path = OUT / f"{BASE}.pdf"
    def footer(canvas, doc):
        canvas.setFont("CVSerif", 12)
        canvas.drawCentredString(A4[0]/2, 10*mm, str(doc.page))
    doc = BaseDocTemplate(
        str(path), pagesize=A4, leftMargin=30*mm, rightMargin=15*mm,
        topMargin=20*mm, bottomMargin=20*mm,
        title="CampoView. Главы 1–2", author="CampoView",
    )
    frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height,
                  leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates(PageTemplate(id="report", frames=frame, onPage=footer))
    doc.build(story)
    return path


def validate(docx_path, pdf_path, items, source, mapping):
    doc = Document(docx_path)
    headings = [p.text for p in doc.paragraphs if p.style.name.startswith("Heading")]
    assert sum(p.style.name == "Heading 1" for p in doc.paragraphs) == 3
    assert len(doc.tables) == sum(k == "table" for k, _ in items) == 6
    assert len(doc.inline_shapes) == 4
    assert len(mapping) == 24
    assert "TODO" not in source and "TBD" not in source
    assert SOURCE.read_text().count("\n## ") == 16
    pdf = pymupdf.open(pdf_path)
    text = "\n".join(p.get_text() for p in pdf)
    for expected in ["1 Анализ предметной", "2 Проектирование", "2.10 Выводы", "Kotler", "assistant_usage", "campaign_proposal"]:
        assert expected in text, f"Missing PDF content: {expected}"
    assert "\ufffd" not in text, "PDF encoding corruption"
    overflows = []
    for i, page in enumerate(pdf):
        for block in page.get_text("dict")["blocks"]:
            if block["type"] == 0:
                for line in block["lines"]:
                    if line["bbox"][0] < 30*mm-4 or line["bbox"][2] > A4[0]-15*mm+4:
                        overflows.append({"page": i+1, "bbox": line["bbox"]})
    assert not overflows, overflows[:5]
    report = {
        "source_sha256": hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
        "body_words": len(re.findall(r"\S+", source.split("# Список")[0])),
        "pdf_pages": len(pdf),
        "headings": headings,
        "tables": len(doc.tables), "figures": len(doc.inline_shapes), "sources": len(mapping),
        "references_renumbered_by_first_citation": mapping,
        "pdf_font": Path(SERIF).name,
        "pdf_text_overflows": overflows,
        "note": "PDF is an independent reading copy; Word pagination can differ. Not a full thesis or plagiarism report.",
    }
    (OUT / "validation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n")
    # A few representative pages, including both chapter starts and dense material.
    chapter2 = next(i for i, p in enumerate(pdf) if "2 Проектирование веб-сервиса" in p.get_text())
    er = next(i for i, p in enumerate(pdf) if "Рисунок 2.3" in p.get_text())
    ai = next(i for i, p in enumerate(pdf) if "Рисунок 2.4" in p.get_text())
    for i in sorted({0, chapter2, er, ai, len(pdf)-1}):
        pdf[i].get_pixmap(matrix=pymupdf.Matrix(1.3, 1.3)).save(OUT / f"proof-page-{i+1}.png")
    print(json.dumps({k: v for k, v in report.items() if k not in {"headings", "references_renumbered_by_first_citation"}}, ensure_ascii=False, indent=2))


def main():
    FIG.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("proof-page-*.png"):
        old.unlink()
    source = SOURCE.read_text()
    text, mapping = canonical_text(source)
    (OUT / f"{BASE}.md").write_text(text)
    make_figures()
    items = list(blocks(text))
    docx_path = docx_file(items)
    pdf_path = pdf_file(items)
    validate(docx_path, pdf_path, items, source, mapping)


if __name__ == "__main__":
    main()
