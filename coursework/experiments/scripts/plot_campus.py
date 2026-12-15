"""Сводка ГУК из полного window.batch.json() (JSON или gzip).

python plot_campus.py [путь к series.json.gz] [--check-only | --partial]

В CSV времена *From10S отсчитываются от 10:00, *Ms — календарь модели.
Пустое поле — нет наблюдений. west/east — события, включая повторы.
counterStartMissing — пропуски исходной точки, counterMissing — конечной.
"""

import argparse
import csv
import gzip
import json
import math
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from statistics import fmean


ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "experiments/results"
FIGURES = ROOT / "figures"
BELL = int(datetime(2026, 12, 16, 10, tzinfo=timezone.utc).timestamp() * 1000)
START = BELL - 300_000
SOURCE, TARGET = "room-524", "room-515y"
GROUPS = [f"iu5-7{i}b" for i in range(1, 7)] + [
    "iu5i-71b", "iu5c-91b", "iu5c-92b", "iu5c-93b",
]
BASE = dict(count=174, counter=50, staggerMinutes=0, throughput=2,
            followWeight=1, separationWeight=1, neighborAngleDeg=30, pathTimeMargin=1.2)
CASES = {
    "base": ("База", {}),
    **{f"n{n}": (f"Поток: {n} чел.", dict(count=n)) for n in (87, 290)},
    **{f"c{n}": (f"Встречные: {n} чел.", dict(counter=n)) for n in (0, 100, 150)},
    **{f"s{n}": (f"Сдвиг: +{n} мин", dict(staggerMinutes=n)) for n in (1, 3, 5)},
    **{f"d{n}": (f"515ю: {n} чел./с", dict(throughput=n)) for n in (1, 3)},
    **{f"k{n}": (f"Запас: k = {n}", dict(pathTimeMargin=n)) for n in (2, 3)},
    "angle0": ("Без согласования", dict(neighborAngleDeg=1e-14)),
    "sep05": ("Разделение ×0,5", dict(separationWeight=0.5)),
}


def check(actual, expected, name):
    if expected is None:
        if actual is None:
            return
    elif type(actual) in (float, int) and math.isclose(actual, expected, rel_tol=1e-12):
        return
    raise ValueError(f"{name}: получено {actual!r}, ожидается {expected!r}")


def load(path, partial):
    with path.open("rb") as stream:
        compressed = stream.read(2) == b"\x1f\x8b"
    with (gzip.open if compressed else open)(path, "rt", encoding="utf-8-sig") as src:
        batch = json.load(src)
    widths = {f"w{i}": i / 10 for i in range(8, 13)}
    if not isinstance(batch, list):
        raise ValueError("ожидается массив window.batch.json()")
    ids = Counter(r["scenario"]["id"] for r in batch)
    expected = Counter(list(CASES) + list(widths))
    if ids - expected or (not partial and expected - ids):
        raise ValueError(f"не хватает: {dict(expected - ids)}, лишние: {dict(ids - expected)}")
    campus = {}
    for run in batch:
        scenario = run["scenario"]
        key = scenario["id"]
        if key in widths and scenario["kind"] == "bottleneck":
            check(scenario["width"], widths[key], key)
            check(run["data"]["widthM"], widths[key], key)
        elif key in CASES and scenario["kind"] == "campus":
            settings = run["data"]["settings"]
            params = {**BASE, **CASES[key][1]}
            for field, value in params.items():
                if field in ("neighborAngleDeg", "pathTimeMargin"):
                    check(settings[field], value, f"{key}.settings.{field}")
                    if field not in scenario:
                        continue
                check(scenario[field], value, f"{key}.{field}")
            campus[key] = {**run, "scenario": {**params, **scenario}}
        else:
            raise ValueError(f"{key}: неверный тип сценария")
    if not campus:
        raise ValueError("нет результатов ГУК")
    print(f"ГУК: {len(campus)}/15, сужения: {len(batch) - len(campus)}/5")
    return campus


def validate_trips(data, scenario):
    n, reverse = scenario["count"], scenario["counter"]
    groups = {a["agentIndex"]: a["groupId"] for a in data["agents"]}
    sizes = Counter({g: n // 10 + (i < n % 10) for i, g in enumerate(GROUPS)})
    if reverse:
        sizes["counter"] = reverse
    if (len(data["agents"]) != n + reverse or set(groups) != set(range(n + reverse))
            or Counter(groups.values()) != sizes):
        raise ValueError("неверный состав групп или индексы агентов")

    report = data["report"]
    trips = report["trips"]
    pairs = {(t["agentIndex"], t["occurrenceIndex"]): t for t in trips}
    if len(trips) != 2 * len(groups) or len(pairs) != len(trips):
        raise ValueError("ожидается по два назначения без повторов на каждого агента")
    for i, group in groups.items():
        points = ("counter-start", "counter-end") if group == "counter" else (SOURCE, TARGET)
        shift = scenario["staggerMinutes"] if group in GROUPS[5:] else 0
        for j, point in enumerate(points):
            trip = pairs[i, j]
            if trip["pointId"] != point:
                raise ValueError(f"агент {i}: ожидалась точка {point}")
            planned = BELL + ((10 + shift) if j else -90) * 60_000
            if trip["plannedMs"] != planned:
                raise ValueError(f"агент {i}: неверное расписание {point}")
            start, end = trip["departedMs"], trip["arrivedMs"]
            if any(t is not None and not START <= t <= report["modelTimeMs"]
                   for t in (start, end)):
                raise ValueError(f"агент {i}: событие вне расчёта")
            if start is not None and end is not None and end < start:
                raise ValueError(f"агент {i}: отрицательное время пути")
            if trip["departureKind"] == "exit" and start is None:
                raise ValueError(f"агент {i}: выход без времени")
            travel = None if start is None or end is None else (end - start) / 1000
            delay = None if end is None else max(0, end - planned) / 1000
            check(trip["travelTimeS"], travel, f"{i}.{point}.travelTimeS")
            check(trip["latenessS"], delay, f"{i}.{point}.latenessS")
    return trips


def mean(values):
    return fmean(values) if values else None


def summarize(run):
    scenario, data = run["scenario"], run["data"]
    for name in ("followWeight", "separationWeight"):
        check(data["settings"][name], scenario[name], name)
    check(data["settings"]["stepFrequencyHz"], 30, "Гц")
    series = data["series"]
    if not 900 <= len(series) <= 1800 or data["steps"] != 30 * len(series):
        raise ValueError("неполная секундная серия или неверное число шагов")
    report = data["report"]
    if abs(report["modelTimeMs"] - START - len(series) * 1000) > 0.001:
        raise ValueError("конец отчёта не согласуется с числом шагов")
    rooms = {r["pointId"]: r for r in report["rooms"]}
    for second, sample in enumerate(series, 1):
        check(sample["elapsedS"], second, "elapsedS")
        check(sample["density"], sample["inZone"] / 30, f"density[{second}]")
        if (sample["rooms"][TARGET]["entry"] > rooms[TARGET]["maxEntryQueue"]
                or sample["rooms"][SOURCE]["exit"] > rooms[SOURCE]["maxExitQueue"]):
            raise ValueError(f"секунда {second}: очередь выше пошагового максимума")

    trips = validate_trips(data, scenario)
    main = [t for t in trips if t["pointId"] == TARGET]
    initial = [t["arrivedMs"] for t in trips
               if t["pointId"] == SOURCE and t["arrivedMs"] is not None]
    reverse = sum(t["pointId"] == "counter-end" and t["arrivedMs"] is not None for t in trips)
    arrivals = [t["arrivedMs"] for t in main if t["arrivedMs"] is not None]
    exits = [t for t in main if t["departureKind"] == "exit"]
    departures = [t["departedMs"] for t in exits]
    travel = [(t["arrivedMs"] - t["departedMs"]) / 1000 for t in exits
              if t["arrivedMs"] is not None]
    late = [(t["arrivedMs"] - t["plannedMs"]) / 1000 for t in main
            if t["arrivedMs"] is not None and t["arrivedMs"] > t["plannedMs"]]
    crossings = Counter(c["direction"] for c in data["crossings"])
    if set(crossings) - {"west", "east"}:
        raise ValueError("неизвестное направление пересечения")
    metrics = data["zone"]["metrics"]
    summary = dict(
        entered524By10=sum(t <= BELL for t in initial),
        firstEntry524Ms=min(initial, default=None), lastEntry524Ms=max(initial, default=None),
        missing524=len(main) - len(initial), exited524=len(exits),
        earlyExits524=sum(t < BELL for t in departures),
        entered515By1010=sum(t <= BELL + 600_000 for t in arrivals),
        onTime=len(arrivals) - len(late), arrived=len(arrivals),
        missing=len(main) - len(arrivals), late=len(late),
        meanDelayLateS=mean(late), maxDelayS=max(late, default=None),
        completedTransfers=len(travel), meanTravelS=mean(travel), maxTravelS=max(travel, default=None),
        maxEntry515=rooms[TARGET]["maxEntryQueue"], maxExit524=rooms[SOURCE]["maxExitQueue"],
        counterArrived=reverse, counterMissing=scenario["counter"] - reverse,
        west=crossings["west"], east=crossings["east"],
        **{k: metrics[k] for k in ("averageDensity", "peakDensity", "averageSpeedMps")},
    )
    for key, value in summary.items():
        check(data["summary"][key], value, key)
    summary["counterStartMissing"] = sum(
        t["pointId"] == "counter-start" and t["arrivedMs"] is None for t in trips
    )
    for point, count in ((TARGET, len(arrivals)), ("counter-end", reverse)):
        check(series[-1]["rooms"][point]["occupancy"], count, point)
    if len(series) < 1800 and (summary["missing"] or summary["counterMissing"]):
        raise ValueError("ранняя остановка при незавершённых маршрутах")
    summary["minTravelS"] = min(travel, default=None)
    summary["latePctArrived"] = 100 * len(late) / len(arrivals) if arrivals else None
    for event, times in (("Exit524", departures), ("Entry515", arrivals)):
        seconds = [(t - BELL) / 1000 for t in times]
        for label, fn in (("min", min), ("mean", mean), ("max", max)):
            summary[f"{label}{event}From10S"] = fn(seconds) if seconds else None
    return {**scenario, "wallS": run.get("wallS"), "elapsedS": len(series), **summary}


def controls(row):
    for label, event in (("Выход из 524", "Exit524"), ("Вход в 515ю", "Entry515")):
        values = [row[f"{k}{event}From10S"] for k in ("min", "mean", "max")]
        if values[0] is None:
            print(f"{label}: нет событий")
            continue
        clocks = [datetime.fromtimestamp((BELL + round(t * 1000)) / 1000, timezone.utc).strftime("%H:%M:%S.%f")[:-3]
                  for t in values]
        print(f"{label}, первый / среднее / последний: {' / '.join(clocks)}; "
              + " / ".join(f"{t:.3f}" for t in values) + " с от 10:00")
    print(f"Дошли: {row['arrived']}/{row['count']}, с выходом из 524: {row['completedTransfers']}")
    if row["completedTransfers"]:
        print("Путь, мин. / среднее / макс., с: "
              + " / ".join(f"{row[k + 'TravelS']:.3f}" for k in ("min", "mean", "max")))


def plot(campus, rows):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import MaxNLocator, MultipleLocator

    FIGURES.mkdir(parents=True, exist_ok=True)
    blue, rust = "#12385a", "#b54b10"
    plt.rcParams.update({"font.size": 10, "axes.spines.top": False, "axes.spines.right": False,
                         "axes.axisbelow": True, "grid.color": "0.85", "savefig.dpi": 300})
    fig, (outgoing, incoming, bottom) = plt.subplots(3, figsize=(16 / 2.54, 14 / 2.54), sharex=True)
    fig.subplots_adjust(left=.16, right=.97, top=.91, bottom=.115, hspace=.16)
    departures = {}
    first_minute = 0
    for key, label, color, style in (("base", "База", blue, "-"),
                                     ("c0", "Без встречных", rust, "--"),
                                     ("k3", "Запас: k = 3", "#126047", "-.")):
        data = campus[key]["data"]
        series = data["series"]
        x = [(s["elapsedS"] - 300) / 60 for s in series]
        main = [t for t in data["report"]["trips"] if t["pointId"] == TARGET]
        for ax, field in ((outgoing, "departedMs"), (incoming, "arrivedMs")):
            times = sorted((t[field] - BELL) / 60_000 for t in main if t[field] is not None
                           and (field == "arrivedMs" or t["departureKind"] == "exit"))
            if field == "departedMs":
                departures[key] = times
            if times and times[0] < 0:
                first_minute = -5
            ax.step([-5, *times, x[-1]], [*range(len(times) + 1), len(times)], where="post",
                    label=label, color=color, linestyle=style, linewidth=1.8)
        bottom.plot(x, [s["density"] for s in series], color=color, linestyle=style, linewidth=1.3)
        if any(s["inZone"] for s in series[:300]):
            first_minute = -5
    if departures["base"] == departures["c0"] and departures["base"]:
        times = departures["base"]
        outgoing.annotate("База и вариант без\nвстречных совпадают",
                          xy=(times[len(times) // 2], len(times) // 2), xytext=(8.6, 62),
                          fontsize=9, va="center", bbox={"fc": "white", "ec": "none", "pad": 2},
                          arrowprops={"arrowstyle": "->", "lw": .9})
    outgoing.legend(loc="lower center", bbox_to_anchor=(.5, 1), ncol=3, frameon=False,
                    handlelength=3, columnspacing=1.3)
    outgoing.set_ylabel("Вышли из 524,\nвсего чел.")
    incoming.set_ylabel("Вошли в 515ю,\nвсего чел.")
    for ax in (outgoing, incoming):
        ax.set_yticks([0, 50, 100, 150, BASE["count"]])
    bottom.set_ylabel("Плотность в зоне,\nчел./м²")
    bottom.set_xlabel("Время от 10:00, мин")
    bottom.yaxis.set_major_formatter(lambda y, _: f"{y:g}".replace(".", ","))
    bottom.xaxis.set_major_locator(MultipleLocator(2))
    bottom.set_xlim(left=first_minute - .15, right=bottom.dataLim.xmax + .2)
    for ax in (outgoing, incoming, bottom):
        ax.set_ylim(bottom=0)
        ax.margins(x=0)
        ax.grid(axis="y")
        for minute in (0, 10):
            ax.axvline(minute, color="0.4", linestyle=":", zorder=0)
    fig.savefig(FIGURES / "campus-time.png")
    plt.close(fig)

    fig, axes = plt.subplots(1, 2, sharey=True, figsize=(16 / 2.54, 15 / 2.54))
    missing = any(r["missing"] for r in rows)
    fig.subplots_adjust(left=.32, right=.98, bottom=.17 if missing else .12, top=.99, wspace=.23)
    labels = [CASES[r["id"]][0] + (f" ({r['missing']})" if r["missing"] else "") for r in rows]
    if missing:
        fig.text(.5, .015, "В скобках — число не дошедших до 515ю, чел.", ha="center", fontsize=9)
    axes[0].set_yticks(range(len(rows)), labels, fontsize=9)
    axes[0].set_ylim(len(rows) - .45, -.55)
    for ax, field, label, color in zip(axes, ("meanTravelS", "latePctArrived"),
                                     ("Среднее время\nперехода, с", "Опоздали к своей паре,\n% от прибывших"),
                                     (blue, rust)):
        values = [r[field] for r in rows]
        limit = 100 if field == "latePctArrived" else max([1] + [v for v in values if v is not None])
        for i, value in enumerate(values):
            if value is not None:
                ax.barh(i, value, height=.59, color=color if i else "black")
            text = "—" if value is None else f"{value:.1f}".replace(".", ",")
            ax.text((value or 0) + limit * .035, i, text, va="center", fontsize=9)
        for i in (0, 2, 5, 8, 10, 12):
            ax.axhline(i + .5, color="0.76", linewidth=.7)
        ax.set_xlim(0, limit * 1.43)
        if field == "latePctArrived":
            ax.set_xticks([0, 25, 50, 75, 100])
        else:
            ax.xaxis.set_major_locator(MaxNLocator(nbins=4, integer=True))
        ax.tick_params(axis="y", length=0)
        ax.grid(axis="x")
        ax.set_xlabel(label)
    fig.savefig(FIGURES / "campus-factors.png")
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input", type=Path, nargs="?", default=RESULTS / "series.json.gz")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check-only", action="store_true", help="проверить без записи CSV и PNG")
    mode.add_argument("--partial", action="store_true", help="проверить часть серии без записи CSV и PNG")
    args = parser.parse_args()
    key = "серия"
    try:
        campus = load(args.input, args.partial)
        rows = []
        for key in CASES:
            if key not in campus:
                continue
            row = summarize(campus[key])
            rows.append(row)
            print(f"{key}: вовремя {row['onTime']}/{row['count']}, вышли до 10:00 {row['earlyExits524']}, "
                  f"опоздали {row['late']}, пропустили старт встречных {row['counterStartMissing']}, "
                  f"не дошли {row['missing']}, не дошли встречные {row['counterMissing']}")
    except (OSError, EOFError, KeyError, ValueError, TypeError, OverflowError) as error:
        parser.error(f"{key}: {error}")
    if "base" in campus:
        controls(rows[0])
    if args.check_only or args.partial:
        return
    plot(campus, rows)
    RESULTS.mkdir(parents=True, exist_ok=True)
    with (RESULTS / "campus-summary.csv").open("w", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


if __name__ == "__main__":
    main()
