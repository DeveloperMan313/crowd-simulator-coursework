"""Сборка РПЗ из Markdown. См. README.md."""
import argparse
from io import BytesIO
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import quote
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH as Align, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from lxml import etree
from PIL import Image
import pymupdf
import pypandoc

from forms import WIDTH, assignment, element, grid, title_page

ROOT = Path(__file__).resolve().parents[1]
HEADING = re.compile(r"^(#{1,2})\s+(.+)$")
ITEM = re.compile(r"^([-*+]|\d+[.)])\s+(.+)$")
CAPTION = re.compile(r"^Таблица \S+ [—–-] ")
REFERENCE = re.compile(r"^\[\d+\]\s")
PICTURE = re.compile(r"^!\[(.+)\]\((.+)\)$")
EQUATION = re.compile(r"^\$\$\s*(.+?)\s*\\tag\{([^{}]+)\}\s*\$\$$")
INLINE = re.compile(r"`[^`]+`|https?://[^\s<>]+")


def cells(row):
    return [s.strip().replace(r"\|", "|") for s in re.split(r"(?<!\\)\|", row.strip("|"))]


def starts_table(lines, i):
    return (i + 1 < len(lines) and "|" in lines[i] and "|" in lines[i + 1]
            and all(re.fullmatch(":?-+:?", x) for x in cells(lines[i + 1])))


def blocks(path):
    raw = path.read_text(encoding="utf-8-sig").splitlines()
    lines = [s.strip() for s in raw]
    i = 0
    while i < len(lines):
        s = lines[i]
        i += 1
        if not s:
            continue
        if h := HEADING.match(s):
            yield "heading", (len(h[1]), h[2])
        elif s.startswith("```"):
            try:
                end = lines.index("```", i)
            except ValueError:
                raise ValueError(f"{path}:{i}: не закрыт блок кода") from None
            yield "code", "\n".join(raw[i:end])
            i = end + 1
        elif img := PICTURE.match(s):
            yield "image", (img[1], path.parent / img[2])
        elif eq := EQUATION.match(s):
            yield "math", eq.groups()
        elif s.startswith(("$$", "![", "#")):
            raise ValueError(f"{path}:{i}: неверная разметка: {s}")
        elif starts_table(lines, i - 1):
            rows = [cells(s)]
            i += 1
            while i < len(lines) and "|" in lines[i] and not lines[i].startswith("$$"):
                rows.append(cells(lines[i]))
                i += 1
            if any(len(row) != len(rows[0]) for row in rows):
                raise ValueError(f"{path}:{i}: разное число столбцов")
            yield "table", rows
        elif CAPTION.match(s):
            yield "caption", s
        else:
            item = ITEM.match(s)
            while i < len(lines) and lines[i] and not (
                    lines[i].startswith(("#", "$$", "![", "```")) or ITEM.match(lines[i])
                    or REFERENCE.match(lines[i]) or CAPTION.match(lines[i]) or starts_table(lines, i)):
                s += " " + lines[i]
                i += 1
            if path.name == "07-sources.md" and (item or REFERENCE.match(s)):
                yield "source", s
            else:
                yield ("item" if item else "text"), s


def equations(parts):
    expressions = [v[0] for kind, v in parts if kind == "math"]
    if not expressions:
        return []
    pandoc = Path(pypandoc.__file__).parent / "files" / "pandoc"
    result = subprocess.run(
        [pandoc, "--from=markdown", "--to=docx", "--fail-if-warnings"],
        input="\n\n".join(f"$${s}$$" for s in expressions).encode(),
        stdout=subprocess.PIPE, check=True)
    with ZipFile(BytesIO(result.stdout)) as z:
        formulas = list(etree.fromstring(z.read("word/document.xml")).iter(qn("m:oMath")))
    if len(formulas) != len(expressions):
        raise ValueError("Pandoc не преобразовал все формулы в OMML")
    return formulas


def field(p, code):
    r = p.add_run()._r
    r.append(element("fldChar", fldCharType="begin"))
    instr = element("instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = f" {code} "
    r.append(instr)
    r.append(element("fldChar", fldCharType="separate"))


def end_field(p):
    p.add_run()._r.append(element("fldChar", fldCharType="end"))


def start_document(count, spacing):
    doc = Document()
    s = doc.sections[0]
    s.page_width, s.page_height = Mm(210), Mm(297)
    s.left_margin, s.right_margin = Mm(25), Mm(15)
    s.top_margin, s.bottom_margin = Mm(15), Mm(18)
    s.footer_distance = Mm(8)
    normal = doc.styles["Normal"]
    normal.font.name, normal.font.size = "Times New Roman", Pt(14)
    normal.paragraph_format.space_after = Pt(0)
    normal.paragraph_format.line_spacing = spacing
    normal.paragraph_format.first_line_indent = Mm(12.5)
    normal.paragraph_format.alignment = Align.JUSTIFY
    for level in (1, 2):
        style = doc.styles[f"Heading {level}"]
        fonts = style.element.rPr.rFonts
        fonts.attrib.clear()
        style.font.name = normal.font.name
        style.font.size = Pt(16 if level == 1 else 14)
        style.font.color.rgb = RGBColor(0, 0, 0)
        style.font.bold = True
        f = style.paragraph_format
        f.first_line_indent = Pt(0)
        f.space_before, f.space_after = Pt(0 if level == 1 else 9), Pt(8)
        f.line_spacing = 1.15
        f.alignment = Align.CENTER if level == 1 else Align.LEFT
        f.keep_with_next = True
        toc = doc.styles.add_style(f"TOC {level}", WD_STYLE_TYPE.PARAGRAPH)
        toc.base_style = normal
        toc.font.size = Pt(12)
        tf = toc.paragraph_format
        tf.first_line_indent, tf.left_indent = Pt(0), Mm((level - 1) * 6)
        tf.alignment, tf.line_spacing = Align.LEFT, 1.05
        tf.tab_stops.add_tab_stop(Mm(WIDTH), WD_TAB_ALIGNMENT.RIGHT, WD_TAB_LEADER.DOTS)
    title_page(doc)
    assignment(doc, count)
    section = doc.add_section()
    section.footer.is_linked_to_previous = False
    footer = section.footer.paragraphs[0]
    compact(footer)
    field(footer, "PAGE")
    end_field(footer)
    return doc


def compact(p, align=Align.CENTER):
    p.alignment = align
    f = p.paragraph_format
    f.first_line_indent = Pt(0)
    f.line_spacing = 1.0
    f.keep_together = True
    return p


def contents(doc, headings, pages):
    title = compact(doc.add_paragraph())
    title.paragraph_format.page_break_before = True
    title.paragraph_format.space_after = Pt(10)
    r = title.add_run("Содержание")
    r.bold, r.font.size = True, Pt(16)
    for i, (level, name) in enumerate(headings):
        p = doc.add_paragraph(style=f"TOC {level}")
        p.paragraph_format.keep_together = True
        if i == 0:
            field(p, r'TOC \o "1-2" \h \z \u')
        link = element("hyperlink", anchor=f"section{i}")
        link.append(p.add_run(f"{name}\t{pages[i]}")._r)
        p._p.append(link)
    end_field(p)


def table(doc, rows):
    weights = [max(5, min(32, max(map(len, col)))) ** 0.75 for col in zip(*rows)]
    if len(weights) == 6:
        weights[0] = max(weights[0], 16 ** 0.75)
    t = grid(doc, [WIDTH * w / sum(weights) for w in weights], len(rows))
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.style = "Table Grid"
    for i, (row, values) in enumerate(zip(t.rows, rows)):
        props = row._tr.get_or_add_trPr()
        props.append(element("cantSplit"))
        if not i:
            props.append(element("tblHeader"))
        for cell, value in zip(row.cells, values):
            p = compact(cell.paragraphs[0], Align.LEFT if i and len(value) > 22 else Align.CENTER)
            p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(2)
            p.paragraph_format.keep_with_next = not i or (len(rows) <= 12 and i < len(rows) - 1)
            r = p.add_run(value)
            r.bold, r.font.size = not i, Pt(11 if len(weights) < 7 else 10)


def figure(doc, label, path, max_height):
    data = BytesIO()
    with Image.open(path) as im:
        w, h = im.size
        clean = im.convert("RGBA" if "A" in im.getbands() else "RGB")
        clean.info.clear()
        clean.save(data, format="PNG")
    p = compact(doc.add_paragraph())
    p.paragraph_format.keep_with_next = True
    p.paragraph_format.space_before = Pt(6)
    p.add_run().add_picture(data, width=Mm(min(WIDTH, w * max_height / h)))
    caption(doc, label, False)


def caption(doc, label, above):
    p = compact(doc.add_paragraph(), Align.LEFT if above else Align.CENTER)
    if not above and len(label) > 90:
        p.paragraph_format.left_indent = p.paragraph_format.right_indent = Mm(24)
    p.paragraph_format.keep_with_next = above
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(5)
    p.add_run(label).font.size = Pt(12)


def formula(doc, node, number):
    p = compact(doc.add_paragraph(), Align.LEFT)
    f = p.paragraph_format
    f.keep_with_next = True
    f.space_before = f.space_after = Pt(6)
    f.tab_stops.add_tab_stop(Mm(WIDTH / 2), WD_TAB_ALIGNMENT.CENTER)
    f.tab_stops.add_tab_stop(Mm(WIDTH), WD_TAB_ALIGNMENT.RIGHT)
    p.add_run("\t")
    p._p.append(node)
    p.add_run(f"\t({number})")


def inline(p, text, *, appendix=False):
    if appendix:
        heading = p.style.name == "Heading 1"
        f = p.paragraph_format
        f.alignment = Align.LEFT
        f.first_line_indent, f.left_indent = Pt(0), Mm(6)
        f.space_before, f.space_after = Pt(3), Pt(0)
        f.line_spacing = 1.43
        if heading or text == "(электронное)":
            r = p.add_run(text)
            r.bold, r.font.size = True, Pt(14)
            return
    pos = 0
    for match in INLINE.finditer(text):
        prefix = p.add_run(text[pos:match.start()])
        if appendix and prefix.text.strip() == "URL:":
            prefix.bold, prefix.font.size = True, Pt(14)
        token = match[0]
        if token.startswith("`"):
            r = p.add_run(token[1:-1])
            r.font.name, r.font.size = "Courier New", Pt(12)
        else:
            url = token.rstrip(".,;")
            target = quote(url, safe=":/?#[]@!$&'()*+,;=%-_~")
            link = element("hyperlink")
            link.set(qn("r:id"), p.part.relate_to(target, RT.HYPERLINK, is_external=True))
            # Точки переноса только в подписи: адрес в отношениях DOCX остаётся целым.
            scheme, address = url.split("://", 1)
            label = scheme + "://" + re.sub(r"([/_?&=-])", r"\1" + "\u200b", address)
            r = p.add_run(url if appendix else label)
            if appendix:
                r.bold, r.font.size = True, Pt(12)
                r.underline = True
                r.font.color.rgb = RGBColor.from_string("1155CC")
            link.append(r._r)
            p._p.append(link)
            p.add_run(token[len(url):])
        pos = match.end()
    p.add_run(text[pos:])


def source_entry(doc, text):
    p = compact(doc.add_paragraph(), Align.LEFT)
    f = p.paragraph_format
    f.left_indent, f.first_line_indent = Mm(9), Mm(-9)
    f.tab_stops.add_tab_stop(Mm(9))
    f.line_spacing = 1.3
    f.space_after = Pt(3)
    number, body = text.split(maxsplit=1)
    p.add_run(number + "\t")
    inline(p, body)


def compose(parts, headings, formulas, pages, count, args):
    doc = start_document(count, args.spacing)
    math = iter(formulas)
    idx = 0
    appendix = False
    for i, (kind, value) in enumerate(parts):
        if kind == "heading":
            level, text = value
            if idx == 1:
                contents(doc, headings, pages)
            p = doc.add_heading(level=level)
            p.paragraph_format.page_break_before = level == 1 and idx > 0
            p._p.append(element("bookmarkStart", id=idx, name=f"section{idx}"))
            if level == 1:
                appendix = text == "Приложение А. Код программы"
            if appendix and level == 1:
                inline(p, text, appendix=True)
            else:
                p.add_run(text)
            p._p.append(element("bookmarkEnd", id=idx))
            idx += 1
        elif kind == "image":
            figure(doc, *value, args.figure_height)
        elif kind == "caption":
            caption(doc, value, True)
        elif kind == "table":
            table(doc, value)
        elif kind == "math":
            formula(doc, next(math), value[1])
        elif kind == "source":
            source_entry(doc, value)
        elif kind == "code":
            doc.paragraphs[-1].paragraph_format.keep_with_next = True
            p = compact(doc.add_paragraph(), Align.LEFT)
            p.paragraph_format.left_indent = Mm(6)
            p.paragraph_format.line_spacing = 1.15
            p.paragraph_format.space_before = p.paragraph_format.space_after = Pt(4)
            r = p.add_run(value)
            r.font.name, r.font.size = "Courier New", Pt(10.5)
        else:
            p = doc.add_paragraph()
            inline(p, value, appendix=appendix)
            if i > 0 and parts[i - 1][0] == "math" and not p.style.paragraph_format.widow_control:
                p.paragraph_format.widow_control = True
            if kind == "item":
                p.paragraph_format.first_line_indent = Mm(-6)
                p.paragraph_format.left_indent = Mm(12.5)
    return doc


def save(doc, path):
    # Не переносим свойства автора, эскиз и хранилище библиографии из шаблона python-docx.
    for part in (doc.part.package, doc.part):
        for key, rel in list(part.rels.items()):
            if not rel.is_external and rel.target_part.partname.startswith(("/docProps/", "/customXml/")):
                del part.rels[key]
    buf = BytesIO()
    doc.save(buf)
    with ZipFile(buf) as src, ZipFile(path, "w") as dst:
        for name in src.namelist():
            dst.writestr(ZipInfo(name), src.read(name), compress_type=ZIP_DEFLATED)


def build(args, tmp):
    files = sorted(args.text.glob("*.md"))
    parts = [block for path in files for block in blocks(path)]
    headings = [v for k, v in parts if k == "heading"]
    if len(headings) < 2 or parts[0][0] != "heading" or headings[0][0] != 1 or headings[1][0] != 1:
        raise ValueError("Нужны аннотация и следующий раздел с заголовками #")
    formulas = equations(parts)
    pages, count = [0] * len(headings), 0
    source = tmp / "rpz.docx"
    rendered = tmp / "rpz.pdf"
    for _ in range(5):
        save(compose(parts, headings, formulas, pages, count, args), source)
        rendered.unlink(missing_ok=True)
        export = ('pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"},'
                  '"ReduceImageResolution":{"type":"boolean","value":"false"}}')
        subprocess.run(["libreoffice", "-env:UserInstallation=" + (tmp / "profile").as_uri(),
                        "--headless", "--convert-to", export, "--outdir", tmp, source],
                       check=True, timeout=120, stdout=subprocess.DEVNULL)
        with pymupdf.open(rendered) as pdf:
            outline = pdf.get_toc()
            if [(n, s.split()) for n, s, _ in outline] != [(n, s.split()) for n, s in headings]:
                raise ValueError(f"Закладки PDF не совпадают с заголовками: {outline}")
            actual = [page for _, _, page in outline]
            if actual[0] != 3:
                raise ValueError("Титул и задание не уместились на двух страницах")
            if actual[1] != 5 or "Содержание" not in pdf[3].get_text():
                raise ValueError("Аннотация и оглавление должны занимать по одной странице")
            if (pages, count) == (actual, len(pdf)):
                break
            pages, count = actual, len(pdf)
    else:
        raise ValueError("Не удалось стабилизировать пагинацию")
    print(f"{count} стр., {len(headings)} заголовков, {len(formulas)} формул")
    if count > 40:
        raise ValueError("Превышен лимит 40 страниц")
    args.out.mkdir(parents=True, exist_ok=True)
    with pymupdf.open(rendered) as pdf:
        pdf.set_metadata({})
        pdf.del_xml_metadata()
        pdf.save(args.out / "РПЗ.pdf", garbage=4, deflate=True, no_new_id=True)
    (args.out / "РПЗ.docx").write_bytes(source.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--text", type=Path, default=ROOT / "text")
    parser.add_argument("--out", type=Path, default=ROOT)
    parser.add_argument("--spacing", type=float, default=1.5)
    parser.add_argument("--figure-height", type=float, default=145, help="максимум в мм")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="rpz-") as tmp:
        build(args, Path(tmp).resolve())
