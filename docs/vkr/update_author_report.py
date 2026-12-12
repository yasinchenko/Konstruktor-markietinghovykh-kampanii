"""Revise the supplied author DOCX without rebuilding its front matter.

Only the chapter text, matching TOC cache, six chapter tables and four diagrams
are changed. No application, database or AI calls are made.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
import subprocess
from zipfile import ZipFile

from docx import Document
from lxml import etree as E
from PIL import Image, ImageDraw, ImageFont
import pymupdf

ROOT = Path(__file__).resolve().parents[2]
INPUT = ROOT / "attached_assets/ВКР_(2_главы)_СинченкоЯ.А._БВТ2255_1796559351664.docx"
OUT = ROOT / "generated-artifacts/vkr"
FIG = OUT / "figures-current"
BASE = "CampoView_VKR_Chapters_1-2_Updated_2026-12-06"
NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
}
W = "{" + NS["w"] + "}"
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


class Figure:
    def __init__(self, height):
        self.image = Image.new("RGB", (1200, height), "white")
        self.draw = ImageDraw.Draw(self.image)

    def text(self, at, text, size=26):
        self.draw.multiline_text(
            at, text, font=ImageFont.truetype(FONT, size), fill="#171717",
            anchor="mm", align="center", spacing=5,
        )

    def box(self, rect, text, size=26):
        while max(self.draw.textlength(line, font=ImageFont.truetype(FONT, size)) for line in text.split("\n")) > rect[2]-rect[0]-18:
            size -= 1
        self.draw.rounded_rectangle(rect, 10, "#f5f5f5", "#222222", 3)
        self.text(((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2), text, size)

    def arrow(self, points, label="", at=None, size=23):
        self.draw.line(points, fill="#333333", width=3, joint="curve")
        a, b = points[-2:]
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = (dx * dx + dy * dy) ** .5
        dx, dy = dx / length, dy / length
        self.draw.polygon([b, (b[0] - 15 * dx + 6 * dy, b[1] - 15 * dy - 6 * dx),
                           (b[0] - 15 * dx - 6 * dy, b[1] - 15 * dy + 6 * dx)], fill="#333333")
        if label:
            xy = at or ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 22)
            font = ImageFont.truetype(FONT, size)
            bbox = self.draw.multiline_textbbox(xy, label, font=font, anchor="mm", align="center", spacing=5)
            self.draw.rectangle((bbox[0]-4, bbox[1]-2, bbox[2]+4, bbox[3]+2), fill="white")
            self.text(xy, label, size)

    def save(self, name):
        path = FIG / name
        self.image.save(path, dpi=(200, 200), optimize=True)
        return path.read_bytes()


def diagrams():
    """Match each image's existing author-defined on-page aspect ratio."""
    FIG.mkdir(parents=True, exist_ok=True)
    x = Figure(459)
    labels = [
        "1. Бриф\n8 обязательных полей",
        "2. Подготовка и проверка\n3 варианта кампании",
        "3. Автозаполнение\nЧерновик варианта",
        "6. Выпуск и экспорт\nМатериалы и назначения",
        "5. Согласование\nОдного варианта",
        "4. Выбор и правки\nОбъёмы сегментов",
    ]
    for (left, top), label in zip([(25, 20), (430, 20), (835, 20), (25, 235), (430, 235), (835, 235)], labels):
        x.box((left, top, left+340, top+140), label, 25)
    for points in [
        [(365, 90), (430, 90)], [(770, 90), (835, 90)],
        [(1005, 160), (1005, 235)], [(835, 305), (770, 305)], [(430, 305), (365, 305)],
    ]:
        x.arrow(points)
    x.text((600, 425), "Уточнение — при необходимости. Выпуск — отдельное действие.", 25)
    flow = x.save("author-flow.png")

    x = Figure(790)
    x.box((270, 25, 930, 180), "Автор / участник\nБраузер: React + Next.js", 31)
    x.box((150, 275, 1050, 465), "Сервер API: Node.js + NestJS\nAccount · Campaign · Audience · Content\nAssistant · Game · Export", 30)
    x.box((20, 575, 365, 735), "Система организации\nСопоставление с CRM,\nотправка и покупки", 25)
    x.box((435, 575, 765, 735), "PostgreSQL\nКампании и результаты\nДоступ через Prisma", 25)
    x.box((835, 575, 1180, 735), "OpenAI API\nПоиск организации,\nварианты и проверка", 25)
    x.arrow([(600, 180), (600, 275)], "HTTPS / JSON", (795, 225), 25)
    x.arrow([(600, 465), (600, 575)], "SQL", (645, 515))
    x.arrow([(930, 465), (1007, 575)], "HTTPS", (1090, 515))
    x.arrow([(270, 465), (192, 575)], "Файлы / ID / API", (130, 515))
    architecture = x.save("architecture.png")

    x = Figure(827)
    rows = [
        ["author_account\nУчётная запись", "campaign\nБриф, номер, revision", "api_key\nЧтение результатов"],
        ["segment\nКритерии, planned_count", "material\nEmail / SMS", "asset\nИзображение"],
        ["participant\nСгенерированный ID", "wheel\nКонфигурация игры", "sector\nИсход и вес"],
        ["promo_rule\nПравило выдачи", "personal_code\nНазначенный код", "spin\nИгровая попытка"],
        ["campaign_proposal\nРедакция и снимок", "proposal_event\nВыбор и согласование", "campaign_job / ai_call\nЗадачи и вызовы"],
    ]
    for points, label, at in [
        ([(360, 75), (430, 75)], "0..1:N", (395, 50)),
        ([(770, 75), (840, 75)], "1:N", (805, 50)),
        ([(535, 130), (535, 155), (190, 155), (190, 180)], "", None),
        ([(600, 130), (600, 180)], "", None),
        ([(360, 235), (430, 235)], "1:N", (395, 212)),
        ([(840, 235), (770, 235)], "1:N", (805, 212)),
        ([(190, 290), (190, 340)], "1:N", (238, 315)),
        ([(770, 395), (840, 395)], "1:N", (805, 370)),
        ([(1010, 450), (1010, 500)], "1:N", (1055, 475)),
        ([(190, 450), (190, 475), (600, 475), (600, 500)], "", None),
        ([(360, 555), (430, 555)], "1:N", (395, 530)),
        ([(840, 555), (770, 555)], "1:0..1", (805, 620)),
        ([(500, 130), (400, 150), (400, 715), (360, 715)], "", None),
        ([(360, 715), (430, 715)], "1:N", (395, 690)),
    ]:
        x.arrow(points, label, at, 21)
    for row, labels in enumerate(rows):
        for col, label in enumerate(labels):
            left, top = 20 + 410 * col, 20 + 160 * row
            x.box((left, top, left+340, top+110), label, 25)
    x.text((600, 802), "Дочерние записи связаны с кампанией; служебные поля не показаны.", 22)
    data = x.save("data-model.png")

    x = Figure(1098)
    for pos, label in [(130, "Автор"), (440, "Интерфейс"), (750, "Сервер"), (1060, "OpenAI")]:
        x.box((pos-115, 15, pos+115, 85), label, 27)
        for y in range(90, 1080, 22):
            x.draw.line([(pos, y), (pos, y+11)], fill="#999999", width=2)
    messages = [
        (130, 440, "Заполнить\n8 полей брифа"),
        (440, 750, "Создать задачу\nс текущей revision"),
        (750, 1060, "Название организации:\nпоиск сведений"),
        (1060, 750, "Сведения\nи ссылки на источники"),
        (750, 1060, "Бриф и контекст:\nподготовить 3 варианта"),
        (1060, 750, "Структурированные\nварианты кампании"),
        (750, 1060, "Бриф и варианты:\nпроверка"),
        (1060, 750, "Замечания\nк вариантам"),
        (750, 440, "Варианты и замечания;\nавтозаполнение"),
        (440, 130, "Выбор, правки\nи уточнение"),
        (130, 440, "Согласовать\nодин вариант"),
        (440, 750, "Сохранить решение;\nвыпуск отдельно"),
    ]
    for i, (left, right, label) in enumerate(messages):
        y = 145 + 80 * i
        x.arrow([(left, y), (right, y)], label, ((left+right)/2, y-28), 23)
    sequence = x.save("assistant-sequence.png")
    return [flow, architecture, data, sequence]


def text(element):
    return "".join(element.xpath(".//w:t/text()", namespaces=NS))


def replace_text(element, value):
    nodes = element.xpath(".//w:t", namespaces=NS)
    if not nodes:
        run = E.SubElement(element, W + "r")
        nodes = [E.SubElement(run, W + "t")]
    nodes[0].text = value
    nodes[0].set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    for node in nodes[1:]:
        node.text = ""


def xml_bytes(root):
    return E.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def write_package(source, target, modified):
    with ZipFile(source) as src, ZipFile(target, "w") as dst:
        for info in src.infolist():
            dst.writestr(info, modified.get(info.filename, src.read(info.filename)))


def locked_prefix(root):
    children = []
    for child in root.find("w:body", NS):
        if child.tag == W + "sdt":
            break
        children.append(E.tostring(child, method="c14n"))
    return children


def render(docx_path):
    executable = shutil.which("libreoffice") or shutil.which("soffice")
    if not executable:
        raise RuntimeError("LibreOffice is required to verify pagination and TOC.")
    profile = (ROOT / ".local/lo-vkr-current").as_uri()
    result = subprocess.run([
        executable, "-env:UserInstallation=" + profile, "--headless",
        "--convert-to", "pdf", "--outdir", str(OUT), str(docx_path),
    ], capture_output=True, text=True, timeout=120)
    (OUT / "render.log").write_text(result.stdout + result.stderr)
    if result.returncode or not docx_path.with_suffix(".pdf").exists():
        raise RuntimeError("DOCX rendering failed; see generated render.log")


def norm(s):
    return re.sub(r"\s+", "", s).casefold()


def update_toc(root, pdf_path):
    pages = pymupdf.open(pdf_path)
    lines = [[line.strip() for line in p.get_text().splitlines() if line.strip()] for p in pages]
    toc_pages = {i for i, p in enumerate(pages) if re.search(r"(?m)^Оглавление\s*$", p.get_text())}
    assert toc_pages, "TOC not found in PDF"
    result = {}
    toc = root.find("w:body/w:sdt", NS)
    assert toc is not None
    for paragraph in toc.findall(".//w:p", NS):
        nodes = paragraph.findall(".//w:t", NS)
        if len(nodes) < 2 or not (nodes[-1].text or "").isdigit():
            continue
        label = "".join(n.text or "" for n in nodes[:-1]).strip()
        hits = [
            i+1 for i, page_lines in enumerate(lines) if i not in toc_pages
            and any(norm(" ".join(page_lines[start:start+count])) == norm(label)
                    for start in range(len(page_lines)) for count in range(1, 4))
        ]
        assert hits, "Missing heading: " + label
        nodes[-1].text = str(hits[0])
        result[label] = hits[0]
    assert len(result) >= 20
    return result, len(pages)


def export_markdown(docx_path):
    d = Document(docx_path)
    parts = ["<!-- Updated from the latest author DOCX; see update_author_report.py. -->", ""]
    active = False
    image_names = ["author-flow.png", "architecture.png", "data-model.png", "assistant-sequence.png"]
    for item in d.iter_inner_content():
        if hasattr(item, "text"):
            value = item.text.strip()
            if value == "ВВЕДЕНИЕ":
                active = True
            if not active or not value:
                continue
            if value.startswith("Рисунок 2."):
                number = int(re.match(r"Рисунок 2\.(\d)", value).group(1))
                parts += [f"![{value}](../../generated-artifacts/vkr/figures-current/{image_names[number-1]})", ""]
            prefix = "# " if item.style.name == "Heading 1" else "## " if item.style.name == "Heading 2" else ""
            parts += [prefix + value, ""]
        elif active:
            rows = [[c.text.replace("\n", " / ").replace("|", "\\|") for c in row.cells] for row in item.rows]
            parts += ["| " + " | ".join(rows[0]) + " |", "| " + " | ".join("---" for _ in rows[0]) + " |"]
            parts += ["| " + " | ".join(r) + " |" for r in rows[1:]] + [""]
    (ROOT / "docs/vkr/CHAPTERS-1-2.md").write_text("\n".join(parts))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, default=INPUT)
    args = parser.parse_args()
    source = args.source
    original = source.read_bytes()
    source_hash = sha256(original).hexdigest()
    OUT.mkdir(parents=True, exist_ok=True)
    changes = json.loads((Path(__file__).with_name("author_report_revision.json")).read_text())
    with ZipFile(BytesIO(original)) as z:
        root = E.fromstring(z.read("word/document.xml"))
        settings = E.fromstring(z.read("word/settings.xml"))
        relationships = E.fromstring(z.read("word/_rels/document.xml.rels"))
    body = root.find("w:body", NS)
    paragraphs = body.findall("w:p", NS)
    tables = body.findall("w:tbl", NS)
    assert len(paragraphs) == 352 and len(tables) == 7, "Unexpected author revision"
    assert text(paragraphs[183]) == "ВВЕДЕНИЕ"
    assert text(paragraphs[285]) == "2.6 Проверка, уточнение и стоимость генерации"
    assert text(paragraphs[275]).startswith("Для расширенного ассистента проектируется")
    front_matter = locked_prefix(root)
    bibliography = [E.tostring(p, method="c14n") for p in paragraphs[327:]]

    for index, value in changes["paragraphs"].items():
        paragraph = paragraphs[int(index)]
        assert text(paragraph), "Attempt to replace a blank author paragraph"
        assert not paragraph.xpath(".//w:drawing", namespaces=NS)
        replace_text(paragraph, value)
    for table, row, column, value in changes["table_cells"]:
        cell = tables[table].findall("w:tr", NS)[row].findall("w:tc", NS)[column]
        replace_text(cell.find("w:p", NS), value)
    proposal_row = deepcopy(tables[4].findall("w:tr", NS)[2])
    for cell, value in zip(proposal_row.findall("w:tc", NS), changes["proposal_row"]):
        replace_text(cell.find("w:p", NS), value)
    tables[4].insert(len(tables[4])-1, proposal_row)
    # These author spacers split adjacent tables unnecessarily after revision.
    # Do not remove any paragraph that carries a graphic, break or section.
    for index in [258, 259, 260, 290, 291, 292, 293]:
        paragraph = paragraphs[index]
        assert not text(paragraph) and not paragraph.xpath(
            ".//w:drawing|.//w:pict|.//w:object|.//w:br|.//w:sectPr", namespaces=NS)
        body.remove(paragraph)
    for table in tables[1:]:
        for row_number, row in enumerate(table.findall("w:tr", NS)):
            properties = row.find("w:trPr", NS)
            if properties is None:
                properties = E.Element(W+"trPr")
                row.insert(0, properties)
            for name in ["cantSplit"] + (["tblHeader"] if row_number == 0 else []):
                flag = properties.find("w:"+name, NS)
                if flag is None:
                    flag = E.SubElement(properties, W+name)
                flag.set(W+"val", "true")
    # The uploaded Word file crops the bottoms of three old figures. The new
    # artwork already matches the visible viewport and must not inherit a crop.
    for crop in root.findall(".//a:srcRect", NS):
        for edge in ["l", "t", "r", "b"]:
            crop.set(edge, "0")

    toc = body.find("w:sdt", NS)
    for node in toc.findall(".//w:t", NS):
        if node.text == "2.6 Проверка, уточнение и стоимость генерации":
            node.text = changes["paragraphs"]["285"]
    for field in toc.findall(".//w:fldChar", NS):
        if field.get(W+"fldCharType") == "begin":
            field.set(W+"dirty", "true")
    update = settings.find("w:updateFields", NS)
    if update is None:
        update = E.SubElement(settings, W+"updateFields")
    update.set(W+"val", "true")

    rels = {r.get("Id"): r.get("Target") for r in relationships}
    picture_ids = ["rId8", "rId9", "rId10", "rId11"]
    modified = {
        "word/document.xml": xml_bytes(root),
        "word/settings.xml": xml_bytes(settings),
    }
    for rid, content in zip(picture_ids, diagrams()):
        target = "word/" + rels[rid]
        assert target.startswith("word/media/") and target.endswith(".png")
        modified[target] = content
    output = OUT / (BASE + ".docx")
    write_package(source, output, modified)
    render(output)
    toc_map, page_count = update_toc(root, output.with_suffix(".pdf"))
    modified["word/document.xml"] = xml_bytes(root)
    write_package(source, output, modified)
    render(output)
    final_toc, final_pages = update_toc(root, output.with_suffix(".pdf"))
    assert final_toc == toc_map and final_pages == page_count, "Pagination did not stabilize"

    assert locked_prefix(root) == front_matter, "Front matter changed"
    assert [E.tostring(p, method="c14n") for p in paragraphs[327:]] == bibliography, "Bibliography changed"
    assert sha256(source.read_bytes()).hexdigest() == source_hash, "Input was modified"
    with ZipFile(output) as z, ZipFile(source) as src:
        assert z.testzip() is None
        for name in src.namelist():
            if name not in modified:
                assert src.read(name) == z.read(name), name
    check = Document(output)
    assert len(check.tables) == 7 and len(check.inline_shapes) == 4
    assert check.tables[0]._tbl.xml == Document(source).tables[0]._tbl.xml
    chapter_text = "\n".join(p.text for p in check.paragraphs[183:])
    for obsolete in [
        "Аудитория загружается в CSV", "организация передаёт непрозрачные",
        "ещё не реализовано в текущей схеме", "квоты нельзя", "Стоимость ограничивается",
        "требуется расширить контракт", "Дополнительные варианты запрашиваются после",
    ]:
        assert obsolete not in chapter_text, obsolete
    cited = {int(n) for n in re.findall(r"\[(\d+)\]", chapter_text.split("Список использованных")[0])}
    assert cited == set(range(1, 25)), cited
    archive = ROOT / "docs/source/CampoView_Report_Author_2026-12-06.docx"
    if archive.exists():
        assert sha256(archive.read_bytes()).hexdigest() == source_hash
    else:
        shutil.copyfile(source, archive)
    export_markdown(output)
    report = {
        "source_sha256": source_hash, "output_sha256": sha256(output.read_bytes()).hexdigest(),
        "changed_paragraphs": len(changes["paragraphs"]), "changed_cells": len(changes["table_cells"]),
        "figures": 4, "tables": 7, "chapter_tables": 6, "sources": 24,
        "pages_libreoffice": page_count, "toc_pages": toc_map,
        "front_matter_unchanged": True, "assignment_unchanged": True, "bibliography_unchanged": True,
        "all_other_package_parts_unchanged": True,
    }
    (OUT / "author-revision-validation.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
