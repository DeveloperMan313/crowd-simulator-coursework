"""Построение обеих схем: python model-diagrams.py (Pillow, Liberation Sans)."""
from math import atan2, cos, sin
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

S = 3
ROOT = Path(__file__).parent


def points(coords):
    return [(x * S, y * S) for x, y in coords]


class Diagram:
    def __init__(self, height):
        self.image = Image.new("L", (900 * S, height * S), 255)
        self.draw = ImageDraw.Draw(self.image)

    def text(self, x, y, label, size=22):
        font = ImageFont.truetype("LiberationSans-Regular.ttf", size * S)
        opts = dict(font=font, spacing=3 * S, align="center")
        a, b, c, d = self.draw.multiline_textbbox((0, 0), label, **opts)
        self.draw.multiline_text((x*S-(a+c)/2, y*S-(b+d)/2), label, 0, **opts)

    def block(self, x, y, w, h, label, kind="process"):
        l, r, t, b = x-w/2, x+w/2, y-h/2, y+h/2
        corners = points([(l, t), (r, b)])
        style = dict(outline=0, width=2*S)
        if kind == "test":
            self.draw.polygon(points([(l, y), (x, t), (r, y), (x, b)]), **style)
        elif kind == "terminal":
            self.draw.rounded_rectangle(corners, h*S/2, **style)
        elif kind == "data":
            self.draw.polygon(points([(l+24, t), (r, t), (r-24, b), (l, b)]), **style)
        else:
            self.draw.rectangle(corners, **style)
        self.text(x, y, label)

    def arrow(self, *coords):
        self.draw.line(points(coords), 0, width=2*S, joint="curve")
        (u, v), (x, y) = coords[-2:]
        a = atan2(y-v, x-u)
        base = [(x-14*cos(a+i), y-14*sin(a+i)) for i in (-0.4, 0.4)]
        self.draw.polygon(points([(x, y), *base]), 0)

    def save(self, name):
        self.image.save(ROOT / f"model-{name}.png", dpi=(450, 450))


def structure():
    d = Diagram(536)
    d.block(402, 43, 780, 72, "Входы: карта, группы, расписание, параметры расчёта,\nпериод эксперимента и зоны наблюдения", "data")
    d.block(174, 178, 322, 92, "Навигация\nСетка и поля направлений")
    d.block(631, 178, 322, 92, "Планировщик\nЦели и очереди помещений")
    d.arrow((174, 79), (174, 132))
    d.arrow((631, 79), (631, 132))
    d.arrow((335, 164), (470, 164))
    d.text(402, 146, "Длины", 20)
    d.arrow((470, 191), (335, 191))
    d.text(402, 209, "Цели", 20)
    d.arrow((174, 224), (174, 301))
    d.text(264, 261, "Направления", 20)
    d.arrow((631, 224), (631, 301))
    d.text(512, 261, "Активность, выходы", 20)
    d.block(402, 339, 780, 76, "Движение агентов\nПоиск соседей, расчёт скоростей и устранение пересечений")
    d.arrow((792, 339), (885, 339), (885, 178), (792, 178))
    d.text(836, 235, "Позиции", 19)
    d.arrow((402, 377), (402, 438))
    d.text(540, 407, "Состояние агентов", 20)
    d.block(402, 482, 780, 88, "Выходы: запись движения, показатели посещения помещений,\nплотность и скорость в зонах наблюдения", "data")
    d.save("structure")


def step():
    d = Diagram(886)
    d.block(264, 30, 260, 46, "Начало шага", "terminal")
    d.block(264, 126, 444, 84, "Уточнить цели и заявки.\nОбслужить очереди помещений")
    d.block(264, 241, 444, 84, "Разместить вышедших. Выбрать\nнаправления и построить индекс")
    d.block(264, 386, 460, 136, "Есть ещё агенты\nдля расчёта?", "test")
    d.block(707, 386, 368, 108, "Взять следующего агента.\nНайти соседей, вычислить\nскорость и допустимый ход")
    d.block(264, 556, 454, 140, "Лимит итераций\nисчерпан?", "test")
    d.block(696, 556, 322, 86, "Перестроить индекс.\nПроверить пары дисков")
    d.block(696, 698, 358, 126, "Есть наложения\nсверх допуска?", "test")
    d.block(696, 835, 348, 80, "Внести поправки позиций.\nУвеличить счётчик итераций")
    d.block(264, 698, 444, 86, "Сменить буфер состояния.\nУвеличить номер шага")
    d.block(264, 793, 480, 50, "Обновить показатели и запись", "data")
    d.block(264, 856, 260, 44, "Конец шага", "terminal")
    for y, end in [(53, 84), (168, 199), (283, 318), (454, 486),
                   (626, 655), (741, 768), (818, 834)]:
        d.arrow((264, y), (264, end))
    d.arrow((494, 386), (523, 386))
    d.text(499, 365, "Да", 19)
    d.arrow((707, 332), (707, 301), (264, 301))
    d.text(230, 469, "Нет", 19)
    d.text(292, 640, "Да", 19)
    d.arrow((491, 556), (535, 556))
    d.text(501, 535, "Нет", 19)
    d.arrow((696, 599), (696, 635))
    d.arrow((517, 698), (486, 698))
    d.text(516, 677, "Нет", 19)
    d.arrow((696, 761), (696, 795))
    d.text(724, 778, "Да", 19)
    d.arrow((870, 835), (891, 835), (891, 474), (264, 474))
    d.save("step")


if __name__ == "__main__":
    structure()
    step()
