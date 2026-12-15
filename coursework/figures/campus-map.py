"""Из корня проекта: python coursework/figures/campus-map.py (Matplotlib)."""

import json
from pathlib import Path

from matplotlib.figure import Figure
from matplotlib.patches import Polygon, Rectangle


MAPS = Path(__file__).resolve().parents[1] / "experiments" / "maps"
plan = json.loads((MAPS / "guk.json").read_text(encoding="utf-8"))["data"]
zone = json.loads((MAPS / "guk-zone.json").read_text(encoding="utf-8"))
rooms = {p["id"]: p for p in plan["points"]}
left, top = zone["x"], zone["y"]
right, bottom = left + zone["width"], top + zone["height"]
section = (left + right) / 2
ink, floor, blue, rust = "#182630", "#dce1e4", "#004369", "#a13c12"
width, height = 196, 112
fig = Figure(figsize=(16 / 2.54, 16 / 2.54 * height / width), dpi=508)


def panel(x, y, w, h, x0=0, y0=0, zoom=1):
    """Координаты макета от левого верхнего угла; в плане y растёт вниз."""
    ax = fig.add_axes([x / width, 1 - (y + h) / height, w / width, h / height])
    ax.set(xlim=(x0, x0 + w / zoom), ylim=(y0 + h / zoom, y0), aspect="equal")
    ax.set_axis_off()
    return ax


def label(ax, x, y, text, size=10, align="center", weight="normal"):
    ax.text(x, y, text, fontsize=size, ha=align, va="center", weight=weight,
            family="DejaVu Sans", color=ink, zorder=5)


def control(ax, x, y, w, h):
    ax.add_patch(Rectangle((x, y), w, h, facecolor="#ffdf91", edgecolor=ink,
                           lw=0.9, hatch="///"))


def draw_plan(ax):
    for wall in plan["obstacles"]:
        vertices = [(v["x"], v["y"]) for v in wall["vertices"]]
        ax.add_patch(Polygon(vertices, closed=wall["closed"], fill=wall["closed"],
                             facecolor=floor, edgecolor=ink, lw=0.9))
    control(ax, left, top, zone["width"], zone["height"])


def flow(ax, x, y, length, head, counter=False):
    """Короткие указатели направления, не траектории отдельных людей."""
    end = x + length
    sign = 1 if counter else -1
    start, tip = (x, end) if counter else (end, x)
    base = tip - sign * head
    color = rust if counter else blue
    ax.plot([base, start], [y, y], color=color, lw=1.6,
            linestyle=(0, (2, 1)) if counter else "-", solid_capstyle="butt")
    ax.fill([base, tip, base], [y - head / 2, y, y + head / 2], color=color, lw=0)


bounds = plan["bounds"]
overview = panel(3, 2, bounds["width"], bounds["height"])
draw_plan(overview)
for key, x, y in [("room-515y", 14, 40.5), ("room-524", 177, 14)]:
    room = rooms[key]
    px, py = room["position"]["x"], room["position"]["y"]
    overview.plot([px, x], [py, y + (4 if y < py else -4)], color=ink, lw=0.9)
    overview.plot(px, py, "o", ms=6, color=ink, mec="white", mew=0.8)
    label(overview, x, y, room["name"], 13, weight="bold")

for x, y, length in [(17, 21, 14), (131, 24.3, 18)]:
    flow(overview, x, y - 1.9, length, 3.2)
    flow(overview, x, y + 1.9, length, 3.2, True)
flow(overview, 53, 15.5, 16, 3.4)
flow(overview, 91, 15.5, 16, 3.4, True)
overview.plot([section, section], [bottom, 24], color=ink, lw=0.8)
label(overview, section, 28, "Контрольная зона", 10.5, weight="bold")
label(overview, section, 35, f'{zone["width"]} × {zone["height"]} м')

# Каждая половина масштабной линейки соответствует 10 м модели.
for x, fill in [(123, ink), (133, "white")]:
    overview.add_patch(Rectangle((x, 38), 10, 1.8, fc=fill, ec=ink, lw=0.8))
label(overview, 146, 39, "20 м", align="left")

# Увеличение в шесть раз: повторно рисуем те же полигоны в окне 16 × 9 м.
detail = panel(3, 55, 96, 54, section - 8, top - 2, zoom=6)
draw_plan(detail)
detail.plot([section, section], [top, bottom], color=ink, lw=1.7)
for x in (left, section, right):
    label(detail, x, top - 1, f"{x:g} м", weight="bold" if x == section else "normal")
for x in (left - 4.5, right + 0.5):
    flow(detail, x, top + 1.35, 4, 0.85)
    flow(detail, x, bottom - 1.35, 4, 0.85, True)
label(detail, section, bottom + 1, f"Сечение при x = {section:g} м")

key = panel(106, 55, 89, 54)
flow(key, 0, 5, 14, 4)
flow(key, 0, 16, 14, 4, True)
control(key, 3, 24, 8, 6)
key.add_patch(Rectangle((3, 35), 8, 6, fc=floor, ec=ink, lw=0.9))
key.plot(7, 49, "o", color=ink, ms=6)
for i, text in enumerate(["Основной поток", "Встречный поток", "Контрольная зона",
                          "Препятствие", "Вход в аудиторию"]):
    label(key, 18, 5 + 11 * i, text, 10.5, "left")

fig.savefig(Path(__file__).with_suffix(".png"), facecolor="white")
