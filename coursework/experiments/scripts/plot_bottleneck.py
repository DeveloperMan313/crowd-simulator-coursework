"""Сравнение пяти результатов runBottleneck с табл. 2 Seyfried и соавт.

python plot_bottleneck.py experiments.json --check-only
python plot_bottleneck.py ../results/series.json.gz

Вход — общая браузерная выгрузка или массив результатов runBottleneck
в произвольном порядке (.json или .json.gz). В CSV observed_span_s
относится к фактически наблюдавшимся пересечениям центра, duration_s —
только к полной группе. Пустое поле означает отсутствие оценки.
"""

import argparse
import csv
import gzip
import json
import math
import sys
from pathlib import Path
from statistics import mean


COURSEWORK = Path(__file__).resolve().parents[2]
SERIES = COURSEWORK / "experiments/results/series.json.gz"
SUMMARY = COURSEWORK / "experiments/results/bottleneck-summary.csv"
FIGURE = COURSEWORK / "figures/bottleneck-flow.png"
N = 60
# https://arxiv.org/pdf/physics/0702004v2, с. 6, табл. 2, ΔN = 60.
# Ширина (м) → удельная интенсивность (чел./(м·с)), округлённая в статье.
REFERENCE = {0.8: 1.61, 0.9: 1.86, 1.0: 1.90, 1.1: 1.93, 1.2: 1.97}
SECTIONS = ("entrance", "center", "exit", "door")


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def check_metric(run, key, expected):
    actual = run[key]
    if expected is None:
        if actual is None:
            return
    elif number(actual) and math.isclose(actual, expected, rel_tol=1e-10):
        return
    raise ValueError(f"{key}: получено {actual!r}, по временам ожидается {expected!r}")


def summarize(run):
    width = run["widthM"]
    elapsed = run["elapsedS"]
    times = run["times"]
    if not number(elapsed) or elapsed < 0:
        raise ValueError("некорректное elapsedS")
    if run["count"] != N or not isinstance(times, list) or len(times) != N:
        raise ValueError(f"ожидаются времена {N} участников, включая пропуски")

    ids = set()
    missing = {key: set() for key in SECTIONS}
    centers = []
    for passage in times:
        agent = passage["agentId"]
        if not isinstance(agent, str) or not agent or agent in ids:
            raise ValueError(f"некорректный или повторный agentId: {agent!r}")
        ids.add(agent)
        previous = 0
        for key in SECTIONS:
            time = passage[key]
            if time is None:
                missing[key].add(agent)
                continue
            if not number(time) or not previous <= time <= elapsed + 1e-8:
                raise ValueError(f"{agent}: нарушен порядок или диапазон времён ({key}={time!r})")
            previous = time
        if passage["center"] is not None:
            centers.append(passage["center"])

    for key, absent in missing.items():
        reported = run["missing"][key]
        if not isinstance(reported, list) or len(reported) != len(absent) or set(reported) != absent:
            raise ValueError(f"missing.{key} не согласуется с times")
    if type(run["crossed"]) is not int or run["crossed"] != len(centers):
        raise ValueError("crossed не согласуется с times")

    first = min(centers, default=None)
    last = max(centers, default=None)
    span = last - first if len(centers) >= 2 else None
    check_metric(run, "durationS", span)
    duration = span if len(centers) == N and span > 0 else None
    model = N / duration if duration is not None else None
    specific = model / width if model is not None else None
    check_metric(run, "specificFlow", specific)

    reference = REFERENCE[width] * width
    delta = model - reference if model is not None else None
    relative = 100 * delta / reference if delta is not None else None
    return {
        "width_m": width,
        "count": N,
        "elapsed_s": elapsed,
        **{f"crossed_{key}": N - len(missing[key]) for key in SECTIONS},
        "first_center_s": first,
        "last_observed_center_s": last,
        "observed_span_s": span,
        "duration_s": duration,
        "reference_Js_per_m_s": REFERENCE[width],
        "model_Js_per_m_s": specific,
        "reference_J_per_s": reference,
        "model_J_per_s": model,
        "model_minus_reference_J_per_s": delta,
        "relative_difference_pct": relative,
        "absolute_relative_error_pct": abs(relative) if relative is not None else None,
    }


def read_runs(path):
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8-sig") as source:
        records = json.load(source)
    if not isinstance(records, list) or not all(isinstance(r, dict) for r in records):
        raise ValueError("ожидается JSON-массив объектов")
    if not any("scenario" in r for r in records):
        return records
    runs = []
    for record in records:
        scenario = record["scenario"]
        if scenario["kind"] != "bottleneck":
            continue
        run = record["data"]
        if not number(scenario["width"]) or scenario["width"] != run["widthM"]:
            raise ValueError("ширина в scenario не совпадает с data.widthM")
        runs.append(run)
    return runs


def validate(runs):
    if len(runs) != len(REFERENCE):
        raise ValueError(f"ожидается пять результатов runBottleneck, получено {len(runs)}")
    rows = {}
    for run in runs:
        width = run["widthM"]
        if not number(width) or width not in REFERENCE or width in rows:
            raise ValueError(f"неизвестная или повторная ширина: {width!r}")
        try:
            rows[width] = summarize(run)
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError(f"b = {width} м: {error}") from error
    return [rows[width] for width in REFERENCE]


def plot(rows):
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.figure import Figure
    from matplotlib.ticker import FuncFormatter

    fig = Figure(figsize=(16 / 2.54, 10 / 2.54), dpi=300, layout="constrained")
    FigureCanvasAgg(fig)
    ax = fig.subplots()
    widths = list(REFERENCE)
    ax.plot(widths, [r["reference_J_per_s"] for r in rows], "o-", color="#19496b",
            linewidth=1.6, markersize=7, label="Эксперимент [4], табл. 2")
    # NaN разрывает линию между измерениями по обе стороны пропуска.
    model = [r["model_J_per_s"] if r["model_J_per_s"] is not None else math.nan
             for r in rows]
    if any(map(math.isfinite, model)):
        ax.plot(widths, model, "s--", color="#a43d12", markerfacecolor="white",
                markeredgewidth=1.5, linewidth=1.6, markersize=5, label="Модель")
    ax.set_xlabel("Ширина сужения $b$, м", fontsize=12)
    ax.set_ylabel("Интенсивность $J$, чел./с", fontsize=12)
    ax.set_xticks(widths, [f"{b:.1f}".replace(".", ",") for b in widths])
    ax.yaxis.set_major_formatter(FuncFormatter(lambda y, _: f"{y:g}".replace(".", ",")))
    ax.tick_params(labelsize=11)
    ax.margins(y=0.1)
    ax.grid(axis="y", color="0.85", linewidth=0.7)
    ax.set_axisbelow(True)
    ax.legend(loc="lower center", bbox_to_anchor=(0.5, 1), frameon=False, ncol=2, fontsize=11)
    FIGURE.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(FIGURE)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", nargs="?", type=Path, default=SERIES,
                        help="выгрузка (по умолчанию experiments/results/series.json.gz)")
    parser.add_argument("--check-only", action="store_true", help="проверить без записи PNG и CSV")
    args = parser.parse_args()
    try:
        rows = validate(read_runs(args.input))
    except (OSError, EOFError, KeyError, TypeError, ValueError, OverflowError) as error:
        parser.error(f"ошибка входных данных: {error}")
    for row in rows:
        counts = ", ".join(f"{key}: {row[f'crossed_{key}']}/{N}" for key in SECTIONS)
        status = "без оценки J"
        if row["duration_s"] is not None:
            status = (f"Δt = {row['duration_s']:.3f} с; J = {row['model_J_per_s']:.4f} чел./с; "
                      f"δ = {row['relative_difference_pct']:+.2f}%")
        print(f"b = {row['width_m']:.1f} м: {counts}; {status}", file=sys.stderr)
    errors = [r["absolute_relative_error_pct"] for r in rows if r["duration_s"] is not None]
    if len(errors) == len(REFERENCE):
        print(f"MAPE по пяти ширинам: {mean(errors):.4f}%", file=sys.stderr)
    else:
        print("MAPE по пяти ширинам не определена: есть неполные данные", file=sys.stderr)
    if args.check_only:
        return
    plot(rows)
    SUMMARY.parent.mkdir(parents=True, exist_ok=True)
    with SUMMARY.open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
