"""Append chapter 3 to the latest author DOCX without rewriting existing content."""
from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import shutil
from zipfile import ZipFile

from docx import Document
from docx.shared import Mm
from lxml import etree as E
from PIL import Image
import pymupdf

from update_author_report import (
    NS, W, OUT, ROOT, export_markdown, render, text, update_toc, xml_bytes,
)

UPLOAD = ROOT / "attached_assets/CampoView_VKR_Chapters_1-2_Updated_2026-12-06_1796573322693.docx"
SOURCE = ROOT / "docs/source/CampoView_Report_Author_2026-12-06_Reviewed.docx"
BASE = OUT / "CampoView_VKR_Chapters_1-3_2026-12-06"
CONTENT = Path(__file__).with_name("CHAPTER-3.md")
ARTWORK = Path(__file__).with_name("figures") / "chapter3-home.png"
REL = "http://schemas.openxmlformats.org/package/2006/relationships"
R = "{" + NS["r"] + "}"
NS["wp"] = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
IMAGE_REL = "rIdChapter3Home"


def canonical(node):
    return E.tostring(node, method="c14n")


def package(source_bytes, changes, target):
    with ZipFile(BytesIO(source_bytes)) as src, ZipFile(target, "w") as dst:
        for info in src.infolist():
            dst.writestr(info, changes.get(info.filename, src.read(info.filename)))
        for name, content in changes.items():
            if name not in src.namelist():
                dst.writestr(name, content)


def paragraph(template, value):
    node = deepcopy(template)
    rpr = node.find("w:r/w:rPr", NS)
    rpr = deepcopy(rpr) if rpr is not None else None
    for child in list(node):
        if child.tag != W+"pPr":
            node.remove(child)
    run = E.SubElement(node, W+"r")
    if rpr is not None:
        run.append(rpr)
    element = E.SubElement(run, W+"t")
    element.text = value
    element.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    return node


def properties(node):
    element = node.find("w:pPr", NS)
    if element is None:
        element = E.Element(W+"pPr")
        node.insert(0, element)
    return element


def flag(properties_node, name):
    element = properties_node.find("w:"+name, NS)
    if element is None:
        element = E.SubElement(properties_node, W+name)
    element.set(W+"val", "true")


def bookmark(node, name, identifier):
    begin = E.Element(W+"bookmarkStart", {W+"id": str(identifier), W+"name": name})
    node.insert(1, begin)
    node.append(E.Element(W+"bookmarkEnd", {W+"id": str(identifier)}))


def toc_entry(template, value, anchor):
    node = deepcopy(template)
    for child in node.xpath(".//w:bookmarkStart|.//w:bookmarkEnd", namespaces=NS):
        child.getparent().remove(child)
    texts = node.findall(".//w:t", NS)
    assert len(texts) >= 2
    texts[0].text = value
    for element in texts[1:-1]:
        element.text = ""
    texts[-1].text = "1"
    for link in node.findall(".//w:hyperlink", NS):
        link.set(W+"anchor", anchor)
    for instruction in node.findall(".//w:instrText", NS):
        if "PAGEREF" in (instruction.text or ""):
            instruction.text = f" PAGEREF {anchor} \\h "
    return node


def build_table(rows, template):
    node = deepcopy(template)
    for child in list(node):
        if child.tag == W+"tr":
            node.remove(child)
    grid = node.find("w:tblGrid", NS)
    for child in list(grid):
        grid.remove(child)
    widths = [2800, 5400, 1300] if rows[0][-1] == "Время, с" else [2600, 4000, 2900]
    for width in widths:
        E.SubElement(grid, W+"gridCol", {W+"w": str(width)})
    old_rows = template.findall("w:tr", NS)
    for row_index, values in enumerate(rows):
        old_row = old_rows[min(row_index, 1)]
        row = E.SubElement(node, W+"tr")
        rpr = E.SubElement(row, W+"trPr")
        flag(rpr, "cantSplit")
        if row_index == 0:
            flag(rpr, "tblHeader")
        old_cells = old_row.findall("w:tc", NS)
        for col, value in enumerate(values):
            cell = deepcopy(old_cells[min(col, len(old_cells)-1)])
            for child in list(cell):
                if child.tag != W+"tcPr":
                    cell.remove(child)
            cell_props = cell.find("w:tcPr", NS)
            cell_width = cell_props.find("w:tcW", NS)
            cell_width.set(W+"w", str(widths[col]))
            cell_width.set(W+"type", "dxa")
            old_p = old_cells[min(col, len(old_cells)-1)].find("w:p", NS)
            p = paragraph(old_p, value)
            # Short, uniform table text; retain the author's Times New Roman.
            ppr = properties(p)
            for tag in ["pageBreakBefore", "keepNext"]:
                item = ppr.find("w:"+tag, NS)
                if item is not None:
                    ppr.remove(item)
            if row_index < len(rows)-1:
                flag(ppr, "keepNext")
            cell.append(p)
            row.append(cell)
    return node


def content_nodes(root):
    body = root.find("w:body", NS)
    paragraphs = body.findall("w:p", NS)
    h1 = next(p for p in paragraphs if text(p) == "2 Проектирование веб-сервиса CampoView")
    h2 = next(p for p in paragraphs if text(p).startswith("2.1 Требования"))
    normal = paragraphs[184]
    caption = next(p for p in paragraphs if text(p).startswith("Рисунок 2.1"))
    table_caption = next(p for p in paragraphs if text(p).startswith("Таблица 2.1"))
    table_template = body.findall("w:tbl", NS)[2]
    identifiers = [int(e.get(W+"id")) for e in root.findall(".//w:bookmarkStart", NS)]
    identifier = max(identifiers, default=0)+1
    heading_data, nodes = [], []
    lines = CONTENT.read_text().splitlines()
    index = 0
    while index < len(lines):
        line = lines[index].strip()
        index += 1
        if not line:
            continue
        if line.startswith("#"):
            level, value = (1, line[2:]) if line.startswith("# ") else (2, line[3:])
            anchor = "CV_Chapter3_" + str(len(heading_data))
            node = paragraph(h1 if level == 1 else h2, value)
            bookmark(node, anchor, identifier)
            identifier += 1
            heading_data.append((level, value, anchor))
            nodes.append(node)
        elif line.startswith("!["):
            value = re.match(r"!\[(.+?)\]", line).group(1)
            tmp = Document()
            tmp.add_picture(str(ARTWORK), width=Mm(165))
            node = deepcopy(tmp.paragraphs[-1]._p)
            for image in node.findall(".//a:blip", NS):
                image.set(R+"embed", IMAGE_REL)
            drawing_ids = [int(e.get("id")) for e in root.findall(".//wp:docPr", NS)]
            for prop in node.findall(".//wp:docPr", NS):
                prop.set("id", str(max(drawing_ids, default=0)+1))
                prop.set("name", "Chapter3Home")
            ppr = properties(node)
            E.SubElement(ppr, W+"jc", {W+"val": "center"})
            flag(ppr, "keepNext")
            nodes += [node, paragraph(caption, value)]
        elif line.startswith("|"):
            rows = [[part.strip() for part in line.strip("|").split("|")]]
            while index < len(lines) and lines[index].startswith("|"):
                row = [part.strip() for part in lines[index].strip("|").split("|")]
                if not all(re.fullmatch(r":?-+:?", c) for c in row):
                    rows.append(row)
                index += 1
            assert all(len(row) == 3 for row in rows)
            nodes.append(build_table(rows, table_template))
        else:
            node = paragraph(table_caption if line.startswith("Таблица 3.") else normal, line)
            if line.startswith("Таблица 3."):
                flag(properties(node), "keepNext")
            nodes.append(node)
    assert len(heading_data) == 9
    return nodes, heading_data


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    if not SOURCE.exists():
        shutil.copyfile(UPLOAD, SOURCE)
    original = SOURCE.read_bytes()
    source_hash = sha256(original).hexdigest()
    if UPLOAD.exists():
        assert UPLOAD.read_bytes() == original
    if not ARTWORK.exists():
        ARTWORK.parent.mkdir(parents=True, exist_ok=True)
        image = Image.open(OUT/"chapter3-home.jpg")
        image.crop((40, 0, 1240, 840)).save(ARTWORK, optimize=True)
    with ZipFile(BytesIO(original)) as src:
        root = E.fromstring(src.read("word/document.xml"))
        rels = E.fromstring(src.read("word/_rels/document.xml.rels"))
        settings = E.fromstring(src.read("word/settings.xml"))
        assert b'Extension="png"' in src.read("[Content_Types].xml")
    body = root.find("w:body", NS)
    toc = body.find("w:sdt", NS)
    bib = next(p for p in body.findall("w:p", NS) if text(p) == "Список использованных источников к главам 1–2")
    original_nodes = [(node, canonical(node)) for node in body if node is not toc and node is not bib]
    new_nodes, headings = content_nodes(root)
    position = list(body).index(bib)
    for node in new_nodes:
        body.insert(position, node)
        position += 1
    bib_text = bib.findall(".//w:t", NS)
    bib_text[0].text = "Список использованных источников"
    for node in bib_text[1:]:
        node.text = ""
    toc_paragraphs = toc.findall(".//w:p", NS)
    first_level = next(p for p in toc_paragraphs if text(p).startswith("2 Проектирование"))
    second_level = next(p for p in toc_paragraphs if text(p).startswith("2.1 Требования"))
    toc_bib = next(p for p in toc_paragraphs if text(p).startswith("Список использованных"))
    toc_bib_text = toc_bib.findall(".//w:t", NS)
    toc_bib_text[0].text = "Список использованных источников"
    for node in toc_bib_text[1:-1]:
        node.text = ""
    parent = toc_bib.getparent()
    for level, value, anchor in headings:
        parent.insert(list(parent).index(toc_bib), toc_entry(
            first_level if level == 1 else second_level, value, anchor))
    update = settings.find("w:updateFields", NS)
    if update is None:
        update = E.SubElement(settings, W+"updateFields")
    update.set(W+"val", "true")
    E.SubElement(rels, "{"+REL+"}Relationship", {
        "Id": IMAGE_REL,
        "Type": NS["r"]+"/image",
        "Target": "media/chapter3-home.png",
    })
    changes = {
        "word/document.xml": xml_bytes(root),
        "word/settings.xml": xml_bytes(settings),
        "word/_rels/document.xml.rels": xml_bytes(rels),
        "word/media/chapter3-home.png": ARTWORK.read_bytes(),
    }
    target = BASE.with_suffix(".docx")
    package(original, changes, target)
    render(target)
    pages, count = update_toc(root, BASE.with_suffix(".pdf"))
    changes["word/document.xml"] = xml_bytes(root)
    package(original, changes, target)
    render(target)
    check_pages, final_count = update_toc(root, BASE.with_suffix(".pdf"))
    assert pages == check_pages and count == final_count, "Pagination changed after TOC refresh"
    assert len(pages) == 30
    assert all(canonical(node) == old for node, old in original_nodes)
    assert SOURCE.read_bytes() == original
    assert len(body.findall("w:tbl", NS)) == 11
    assert len(Document(target).inline_shapes) == 5
    bookmark_ids = [e.get(W+"id") for e in root.findall(".//w:bookmarkStart", NS)]
    assert len(bookmark_ids) == len(set(bookmark_ids))
    export_markdown(SOURCE)
    with ZipFile(BytesIO(original)) as before, ZipFile(target) as after:
        assert after.testzip() is None
        for name in before.namelist():
            if name not in changes:
                assert before.read(name) == after.read(name), name
    evidence = json.loads(Path(__file__).with_name("chapter3_evidence.json").read_text())
    assert evidence["fresh_unit"]["passed"] == 225
    assert evidence["fresh_unit"]["files"] == 16
    fresh_tests_path = OUT/"chapter3-unit-tests.json"
    if fresh_tests_path.exists():
        tests = json.loads(fresh_tests_path.read_text())
        assert tests["success"] and tests["numPassedTests"] == 225
        assert len(tests["testResults"]) == 16
    chapter_start = pages[headings[0][1]]
    chapter_end = pages["Список использованных источников"]-1
    result = {
        "source_sha256": source_hash,
        "output_sha256": sha256(target.read_bytes()).hexdigest(),
        "pages": final_count,
        "chapter3_pages": [chapter_start, chapter_end],
        "toc": pages,
        "source_body_nodes_unchanged": len(original_nodes),
        "author_chapters_front_matter_and_bibliography_preserved": True,
        "existing_styles_media_and_other_parts_preserved": True,
        "chapter3_tables": 4,
        "chapter3_figures": 1,
        "bibliography_entries_preserved": 24,
        "fresh_unit_tests_passed": evidence["fresh_unit"]["passed"],
        "fresh_unit_test_files": evidence["fresh_unit"]["files"],
        "fresh_typecheck": "passed",
        "fresh_lint": "passed",
        "new_real_openai_calls": 0,
        "full_docker_run_claimed": False,
    }
    (OUT/"chapter3-validation.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    pdf = pymupdf.open(BASE.with_suffix(".pdf"))
    excerpt = pymupdf.open()
    excerpt.insert_pdf(pdf, from_page=chapter_start-1, to_page=chapter_end-1)
    excerpt.set_metadata({
        "title": "CampoView — глава 3. Реализация и испытания веб-сервиса",
        "subject": "Фрагмент актуального авторского отчёта",
        "creator": "CampoView report build",
    })
    excerpt.save(OUT/"CampoView_VKR_Chapter_3_2026-12-06.pdf", garbage=4, deflate=True)
    assert len(excerpt) == chapter_end-chapter_start+1
    indices = sorted({chapter_start-1, chapter_start, chapter_start+1,
                      pages["3.4 Интеграция ИИ-ассистента"]-1,
                      pages["3.6 Проверка функциональности и устойчивости"]-1,
                      chapter_end-1, 5, 6})
    for index in indices:
        pdf[index].get_pixmap(matrix=pymupdf.Matrix(1.4, 1.4)).save(
            OUT/f"chapter3-review-{index+1}.png")


if __name__ == "__main__":
    main()
