"""Титульный лист и задание. Размеры по горизонтали в мм, по вертикали в пунктах."""
from pathlib import Path

from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH as Align
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt

TOPIC = "Модель-симулятор перемещения людей по улицам/зданиям кампуса"
GROUP = "ИУ5-72Б"
STUDENT = "А.Д. Волощук"
SUPERVISOR = "М.В. Чёрненький"
YEAR = "2026"
WIDTH = 170


def element(tag, **attrs):
    node = OxmlElement("w:" + tag)
    for key, value in attrs.items():
        node.set(qn("w:" + key), str(value))
    return node


def line(doc, height=14, before=0, align=Align.LEFT, indent=0, tab=None):
    p = doc.add_paragraph() if hasattr(doc, "sections") else doc.paragraphs[0]
    f = p.paragraph_format
    f.line_spacing = Pt(height)
    f.space_before = Pt(before)
    f.first_line_indent = Pt(0)
    f.left_indent = Mm(indent)
    p.alignment = align
    if tab:
        f.tab_stops.add_tab_stop(Mm(tab))
    return p


def put(p, text, size=11, bold=False, italic=False, underline=False):
    r = p.add_run(text)
    r.font.size = Pt(size)
    r.bold, r.italic, r.underline = bold, italic, underline
    return p


def rule(p, double=False):
    props = p._p.get_or_add_pPr()
    border = element("pBdr")
    props.insert_element_before(border, "w:tabs", "w:spacing")
    border.append(element("bottom", val="thickThinSmallGap" if double else "single",
                          sz=18 if double else 5, space=2 if double else 0))


def grid(doc, widths, rows=1):
    table = doc.add_table(rows=rows, cols=len(widths))
    table.autofit = False
    for column, width in zip(table.columns, widths):
        column.width = Mm(width)
        for cell in column.cells:
            cell.width = Mm(width)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    return table


def masthead(doc, logo):
    text = ("Министерство науки и высшего образования Российской Федерации\n"
            "Федеральное государственное автономное образовательное учреждение\n"
            "высшего образования\n"
            "«Московский государственный технический университет"
            + ("\n" if logo else " ") + "имени Н.Э. Баумана\n"
            "(национальный исследовательский университет)»\n"
            "(МГТУ им. Н.Э. Баумана)")
    if logo:
        icon, name, _ = grid(doc, [25, 135, 10]).rows[0].cells
        line(icon, 72).add_run().add_picture(str(Path(__file__).with_name("bmstu.png")), Mm(20))
        put(line(name, 13, align=Align.CENTER), text, 11, True)
        rule(line(doc, 4), True)
    else:
        p = put(line(doc, 13, align=Align.CENTER), text, 11, True)
        p.paragraph_format.page_break_before = True
        rule(p, True)


def signature(doc, student, title):
    label = "Студент" if student else "Руководитель курсовой работы"
    table = grid(doc, [20, 37, 28, 36, 49] if student and title else [85, 36, 49], 2)
    top, bottom = (row.cells for row in table.rows)
    put(line(top[0]), label, bold=not title)
    fields = [(-2, "", "(Подпись, дата)"),
              (-1, STUDENT if student else SUPERVISOR, "(И.О.Фамилия)")]
    if student and title:
        fields.append((1, GROUP, "(Группа)"))
    for i, value, hint in fields:
        rule(put(line(top[i], align=Align.CENTER), value, bold=title and i == -1))
        put(line(bottom[i], 11, align=Align.CENTER), hint, 9)
    for cell in (*top, *bottom):
        if not cell.paragraphs[0].runs:
            line(cell, 10)


def title_page(doc):
    masthead(doc, True)
    for label, name, gap in [
        ("ФАКУЛЬТЕТ", "ИНФОРМАТИКА И СИСТЕМЫ УПРАВЛЕНИЯ", 22),
        ("КАФЕДРА", "СИСТЕМЫ ОБРАБОТКИ ИНФОРМАЦИИ И УПРАВЛЕНИЯ", 12),
    ]:
        p = put(line(doc, before=gap, tab=166), label + " ")
        put(p, "          " + name + "\t", underline=True)
    put(line(doc, 27, 68, Align.CENTER), "РАСЧЕТНО-ПОЯСНИТЕЛЬНАЯ ЗАПИСКА", 21, True)
    put(line(doc, 26, 4, Align.CENTER), "К КУРСОВОЙ РАБОТЕ НА ТЕМУ:", 19, True, True)
    topic = put(line(doc, 34, 20, Align.CENTER, 18), TOPIC, 18, True, True)
    topic.paragraph_format.right_indent = Mm(18)
    line(doc, 130)
    signature(doc, True, True)
    line(doc, 25)
    signature(doc, False, True)
    put(line(doc, 18, 88, Align.CENTER), YEAR + " г.", 14, italic=True)


def assignment(doc, count):
    masthead(doc, False)
    put(line(doc, before=8, indent=110), "УТВЕРЖДАЮ")
    put(put(line(doc, indent=110), "Заведующий кафедрой "), "     ИУ5     ", underline=True)
    put(line(doc, 10, align=Align.CENTER, indent=145), "(Индекс)", 8)
    put(line(doc, align=Align.RIGHT), "       В.И. Терехов    ", underline=True)
    put(line(doc, 10, align=Align.CENTER, indent=135), "(И.О.Фамилия)", 8)
    put(line(doc, align=Align.RIGHT), f"«____» _____________ {YEAR} г.")
    put(line(doc, 21, 14, Align.CENTER), "З А Д А Н И Е", 18, True)
    put(line(doc, 20, align=Align.CENTER), "на выполнение курсовой работы", 16, True)
    p = put(line(doc, before=9, tab=166), "по дисциплине ")
    put(p, "      Имитационное моделирование дискретных процессов\t", underline=True)
    put(line(doc, tab=166), "\t", underline=True)
    put(line(doc, before=7), "Студент группы " + GROUP)
    rule(put(line(doc, before=6, align=Align.CENTER), "Волощук Александр Дмитриевич"))
    put(line(doc, 11, align=Align.CENTER), "(Фамилия, имя, отчество)", 9)
    put(put(line(doc, 15, 8), "Тема курсовой работы: "), TOPIC, underline=True)
    put(line(doc, before=7), "Направленность КР (учебная, исследовательская, практическая, производственная, др.)")
    put(line(doc, tab=166), "                                              УЧЕБНАЯ\t", underline=True)
    put(put(line(doc, tab=166), "Источник тематики (кафедра, предприятие, НИР) "),
        "        КАФЕДРА\t", underline=True)
    put(line(doc, before=10), "График выполнения работы: 25% к ___ нед., 50% к ___ нед., 75% к ___ нед., 100% к ___ нед.")
    p = put(line(doc, 15, 12), "Задание ", 12, True, True)
    put(p, "Смоделировать пешеходные потоки в учебном корпусе кампуса.")
    put(line(doc, 15, 4, indent=11), "1.    Исследовать влияние ширины проходов, расписания занятий, встречных потоков, пропускной способности дверей и параметров поведения пешеходов на движение людей.")
    put(line(doc, 15, 4, indent=11), "2.    Сопоставить результаты моделирования с опубликованными данными и выработать рекомендации по организации пешеходного движения в корпусе.")
    put(line(doc, before=10), "Оформление курсовой работы:", 11, True, True)
    put(line(doc, before=5), f"Расчетно-пояснительная записка на _{count}_ листах формата А4.")
    put(line(doc, before=10), f"Дата выдачи задания «____» ______________ {YEAR} г.")
    line(doc, 12)
    signature(doc, False, False)
    signature(doc, True, False)
    put(put(line(doc, 13, 4), "Примечание", underline=True),
        ": Задание оформляется в двух экземплярах: один выдается студенту, второй хранится на кафедре.")
