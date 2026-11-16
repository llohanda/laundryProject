#!/usr/bin/env python3
"""Par tuning report (GDD 9.3, 16.4, 20 M11) from a CSV export of the Supabase `runs` table.

Get the CSV: Supabase dashboard -> Table Editor -> runs -> Export -> CSV
(or run `select * from public.runs` in the SQL Editor and download the result).

Run:  python3 tools/par_report.py runs.csv
      python3 tools/par_report.py runs.csv --version all --exclude-player <uuid> --share 0.5

Par only matters for a clean run: finished, no violations, and no more loads than the
minimum (GDD 7.6: then 3 stars if time <= par, else 2). So the suggestion uses each
player's fastest clean run and sets par where the fastest `share` of players (default a
third) make it. Par is not edited in levels.json: change the level's multiplier (the 4th
argument of level("x-y", ...) in tools/verify_gdd.py), then
    python3 tools/verify_gdd.py --export
and copy tools/items.json, levels.json, fixtures.json into src/content/.

Standard library only (Python 3.9+).
"""
import argparse, csv, json, math, os, sys
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def par_seconds(m10, n_items, sum_cost_ms):
    """GDD 9.3, identical to verify_gdd.py."""
    return (sum_cost_ms + 100 * m10 * (3 * n_items + 10) + 500) // 1000


def suggest_m10(target_ms, n_items, sum_cost_ms):
    """Smallest multiplier (tenths) whose par reaches the target time."""
    for m10 in range(1, 1000):
        if par_seconds(m10, n_items, sum_cost_ms) * 1000 >= target_ms:
            return m10
    return None


def nearest_rank(sorted_values, share):
    """The value at or below which `share` of the values fall (nearest-rank percentile)."""
    if not sorted_values:
        return None
    k = max(1, math.ceil(share * len(sorted_values)))
    return sorted_values[k - 1]


def fmt_s(ms):
    return "-" if ms is None else f"{ms / 1000:.1f}s"


def load_levels():
    with open(os.path.join(ROOT, "src/content/levels.json")) as f:
        levels = json.load(f)["levels"]
    with open(os.path.join(ROOT, "src/content/fixtures.json")) as f:
        par = {p["levelId"]: p for p in json.load(f)["par"]}
    return [(lv, par[lv["id"]]) for lv in levels]


def read_runs(path, version, exclude):
    csv.field_size_limit(sys.maxsize)
    runs = []
    with open(path, newline="", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            if version != "all" and row.get("game_version") != version:
                continue
            if row.get("player_id") in exclude:
                continue
            payload = json.loads(row["payload"]) if row.get("payload") else {}
            result = payload.get("result", {})
            runs.append({
                "player": row["player_id"],
                "level": row["level_id"],
                "outcome": row["outcome"],
                "stars": int(row["stars"]),
                "time_ms": int(row["time_ms"]),
                "loads": int(result.get("loads", 0)),
                "violations": result.get("violations", []),
            })
    return runs


def main():
    with open(os.path.join(ROOT, "package.json")) as f:
        current_version = json.load(f)["version"]
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("csv", help="CSV export of public.runs")
    ap.add_argument("--version", default=current_version,
                    help=f"game_version to include, or 'all' (default {current_version}, the current build)")
    ap.add_argument("--exclude-player", action="append", default=[], metavar="UUID",
                    help="leave a player_id out (repeatable); debug mode shows yours in Settings")
    ap.add_argument("--share", type=float, default=1 / 3,
                    help="share of players whose best clean run should make par (default 0.33)")
    ap.add_argument("--min-players", type=int, default=5,
                    help="fewer players with a clean run than this is flagged as too thin to tune")
    args = ap.parse_args()

    runs = read_runs(args.csv, args.version, set(args.exclude_player))
    if not runs:
        sys.exit(f"No runs for game_version {args.version!r}. Try --version all.")
    by_level = defaultdict(list)
    for r in runs:
        by_level[r["level"]].append(r)

    print(f"Par tuning report: {len(runs)} runs, {len({r['player'] for r in runs})} players, "
          f"game_version {args.version}, par at the fastest {args.share:.0%} of players' best clean run\n")
    header = ("level", "runs", "plyr", "fin", "jam", "quit", "0★", "3★", "clean plyr",
              "best fast", "best med", "par now", "m now", "par new", "m new")
    rows, changes = [], []
    for lv, p in load_levels():
        rs = by_level.get(lv["id"], [])
        outcomes = Counter(r["outcome"] for r in rs)
        scored = [r for r in rs if r["outcome"] != "abandon"]
        clean = [r for r in rs if r["outcome"] == "finished" and not r["violations"]
                 and r["loads"] <= lv["par"]["minLoads"]]
        best = {}
        for r in clean:
            best[r["player"]] = min(best.get(r["player"], r["time_ms"]), r["time_ms"])
        times = sorted(best.values())
        target = nearest_rank(times, args.share)
        m_new = suggest_m10(target, p["itemCount"], p["sumCostMs"]) if target is not None else None
        par_new = par_seconds(m_new, p["itemCount"], p["sumCostMs"]) if m_new else None
        thin = len(times) < args.min_players
        pct = lambda n: f"{n / len(scored):.0%}" if scored else "-"
        rows.append((
            lv["id"], len(rs), len({r["player"] for r in rs}), outcomes["finished"], outcomes["jam"], outcomes["abandon"],
            pct(sum(r["stars"] == 0 for r in scored)), pct(sum(r["stars"] == 3 for r in scored)),
            f"{len(times)}{'*' if thin else ''}", fmt_s(times[0] if times else None),
            fmt_s(nearest_rank(times, 0.5)), f"{lv['par']['seconds']}s", p["multiplierTenths"],
            f"{par_new}s" if par_new else "-", m_new if m_new else "-",
        ))
        if m_new and not thin and m_new != p["multiplierTenths"]:
            changes.append((lv["id"], p["multiplierTenths"], m_new, lv["par"]["seconds"], par_new))

    widths = [max(len(str(x)) for x in col) for col in zip(header, *rows)]
    line = lambda cells: "  ".join(str(c).rjust(w) for c, w in zip(cells, widths))
    print(line(header))
    print(line(["-" * w for w in widths]))
    for row in rows:
        print(line(row))
    print("\nfin/jam/quit: outcomes. 0★/3★: share of finished+jammed runs. clean plyr: players with a run that"
          "\ncould earn 3 stars (finished, no violations, minimum loads); * = fewer than"
          f" {args.min_players}, too thin to tune. best fast/med: fastest and median of those players' best clean times.")

    if changes:
        print("\nSuggested multiplier changes (tools/verify_gdd.py, 4th argument of level(...)):")
        for lid, old, new, par_old, par_new in changes:
            print(f'  level("{lid}", ...): {old} -> {new}   (par {par_old}s -> {par_new}s)')
        print("Then: python3 tools/verify_gdd.py --export, copy tools/{items,levels,fixtures}.json to src/content/,"
              "\nand run npm test (the par solution must still score 3 stars).")
    else:
        print("\nNo multiplier changes suggested (either par already fits or the data is too thin).")


if __name__ == "__main__":
    main()
