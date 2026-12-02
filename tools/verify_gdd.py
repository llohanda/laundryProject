#!/usr/bin/env python3
"""Reference model + verifier for the laundry days GDD (v0.3).

Single source of truth for: item catalog, level contents, par solutions, rule evaluation,
integer numeric rules, fill zones, stars, RNG, per-item outcomes, hamper shuffle.

Run:  python3 verify_gdd.py            prints a report, exits 1 on any failure
      python3 verify_gdd.py --export   also writes items.json, levels.json, fixtures.json next to this file

fixtures.json is what the TypeScript test-suite must load and match (GDD Section 21).
All arithmetic that decides a rule uses INTEGERS (wet bulk in tenths, time in milliseconds).
"""
import json, math, sys, os
from collections import Counter

# ---------------------------------------------------------------- constants (integers only)
SWELL_T = {"low": 10, "medium": 12, "high": 20}      # swell multiplier in tenths
DRUM_W = 90                                          # weight limit (units of 50 g)
DRUM_B = 100                                         # dry bulk limit
DRUM_WET_T = 1000                                    # wet bulk limit in tenths (100.0)
BAG_W, BAG_B, BAG_CAP = 2, 2, 12
MAX_BAGS_PER_LOAD = 2
LOST_THRESHOLD = 2147483648                          # floor(0.5 * 2^32): lost iff u32 < threshold
M32 = 0xFFFFFFFF

# id: (name, W, B, swell, tier, bleeds, hygiene, small, shedder)
ITEMS = {
 "tee_white": ("White T-shirt", 4, 5, "low", "light", False, "clean", False, False),
 "tee_mint": ("Pastel mint T-shirt", 4, 5, "low", "light", False, "clean", False, False),
 "tee_beige": ("Beige T-shirt", 4, 5, "low", "light", False, "clean", False, False),
 "tee_black": ("Black T-shirt", 4, 5, "low", "dark", False, "clean", False, False),
 "tee_grey": ("Grey T-shirt", 4, 5, "low", "dark", False, "clean", False, False),
 "tee_red": ("Bright red T-shirt", 4, 5, "low", "dark", True, "clean", False, False),
 "shirt_white": ("White shirt", 5, 6, "low", "light", False, "clean", False, False),
 "shirt_pastel_yellow": ("Pastel yellow shirt", 5, 6, "low", "light", False, "clean", False, False),
 "shirt_pastel_blue": ("Pastel blue shirt", 5, 6, "low", "light", False, "clean", False, False),
 "shirt_black": ("Black shirt", 5, 6, "low", "dark", False, "clean", False, False),
 "shirt_navy": ("Navy shirt", 5, 6, "low", "dark", False, "clean", False, False),
 "shirt_striped": ("Navy-white striped shirt", 5, 6, "low", "dark", False, "clean", False, False),
 "trousers_black": ("Black trousers", 8, 10, "low", "dark", False, "flex", False, False),
 "hoodie_white": ("White hoodie", 12, 16, "medium", "light", False, "clean", False, False),
 "hoodie_navy": ("Navy hoodie", 12, 16, "medium", "dark", False, "clean", False, False),
 "jeans_blue": ("Blue jeans", 14, 14, "low", "dark", False, "flex", False, False),
 "jeans_lightwash": ("Light-wash jeans", 14, 14, "low", "dark", False, "flex", False, False),
 "jacket_white": ("White light jacket", 10, 18, "low", "light", False, "dirty", False, False),
 "jacket_navy": ("Navy jacket", 10, 18, "low", "dark", False, "flex", False, False),
 "puffer_navy": ("Navy puffer jacket", 12, 26, "high", "dark", False, "flex", False, False),   # round 2: 40 -> 26 so it dries in a third of the 160 dryer
 "towel_white": ("Fluffy white towel", 10, 12, "medium", "light", False, "clean", False, True),
 "towel_pastel": ("Pastel towel", 10, 12, "medium", "light", False, "clean", False, False),
 "towel_navy": ("Navy towel", 10, 12, "medium", "dark", False, "clean", False, False),
 "towel_red": ("Bright red towel", 10, 12, "medium", "dark", True, "clean", False, False),
 "curtain_dark": ("Dark curtain", 18, 24, "medium", "dark", False, "clean", False, False),
 "duvet_white": ("White duvet cover", 18, 28, "high", "light", False, "clean", False, False),
 "sheet_white": ("White sheet set", 20, 24, "medium", "light", False, "clean", False, False),
 "sheet_dark": ("Dark sheet set", 20, 24, "medium", "dark", False, "clean", False, False),
 "rag_grey": ("Grey rag", 2, 2, "low", "dark", False, "dirty", False, False),
 "rag_blue": ("Blue rag", 2, 2, "low", "dark", False, "dirty", False, False),
 "rag_white": ("White rag", 2, 2, "low", "light", False, "dirty", False, True),
 "sock_white": ("White sock", 1, 1, "low", "light", False, "clean", True, False),
 "sock_black": ("Black sock", 1, 1, "low", "dark", False, "clean", True, False),
 "sock_worn_navy": ("Worn gym sock", 1, 1, "low", "dark", False, "flex", True, False),
 "undies_white": ("White underwear", 2, 2, "low", "light", False, "clean", True, False),
 "undies_black": ("Black underwear", 2, 2, "low", "dark", False, "clean", True, False),
 "undies_worn": ("Worn underwear", 2, 2, "low", "dark", False, "flex", True, False),
}

# ---------------------------------------------------------------- care fields (v0.4, GDD 5.2, 5.3)
# id: (tumble, handWash, wrinkles, dryTime). The 37 items above get family values; winter items are explicit.
def _family_care(i):
    if i.startswith(("sock", "undies")): dry = "quick"
    elif i.startswith(("hoodie", "jeans", "puffer", "towel", "curtain", "duvet")): dry = "slow"
    else: dry = "normal"
    return ("ok", False, i.startswith(("shirt", "trousers", "sheet")), dry)

CARE = {i: _family_care(i) for i in ITEMS}

WINTER_ITEMS = {
 # id: (name, W, B, swell, tier, bleeds, hygiene, small, shedder), (tumble, handWash, wrinkles, dryTime)
 "sport_tee_white": (("White sports tee", 3, 4, "low", "light", False, "clean", False, False), ("ok", False, False, "quick")),
 "sport_tee_black": (("Black sports tee", 3, 4, "low", "dark", False, "clean", False, False), ("ok", False, False, "quick")),
 "fleece_navy": (("Navy fleece", 6, 14, "low", "dark", False, "clean", False, False), ("ok", False, False, "quick")),
 "leggings_black": (("Black sports leggings", 3, 3, "low", "dark", False, "clean", False, False), ("no", False, False, "quick")),
 "beanie_navy": (("Navy knit beanie", 1, 2, "low", "dark", False, "clean", True, False), ("no", False, False, "normal")),
 "blouse_rayon": (("Pastel rayon blouse", 2, 4, "low", "light", False, "clean", False, False), ("no", False, True, "normal")),
 "flannel_red": (("Red flannel shirt", 6, 8, "low", "dark", True, "clean", False, False), ("ok", False, True, "normal")),
 "sweater_wool_cream": (("Cream wool sweater", 8, 12, "medium", "light", False, "clean", False, False), ("no", True, False, "slow")),
 "sweater_wool_grey": (("Grey wool sweater", 8, 12, "medium", "dark", False, "clean", False, False), ("no", True, False, "slow")),
 "blouse_silk": (("Ivory silk blouse", 2, 4, "low", "light", False, "clean", False, False), ("no", True, True, "quick")),
 "tights_black": (("Black tights", 1, 1, "low", "dark", False, "clean", True, False), ("no", True, False, "quick")),
}
for _k, (_item, _care) in WINTER_ITEMS.items():
    ITEMS[_k] = _item
    CARE[_k] = _care

# Round 2: outerwear that must be machine-dried; the rack refuses it.
DRYER_ONLY = {"puffer_navy", "jacket_navy", "jacket_white"}

def base(i): return i.split("#")[0]

def it(i):
    n, w, b, s, t, bl, h, sm, sh = ITEMS[base(i)]
    tu, hw, wr, dt = CARE[base(i)]
    return dict(id=i, defId=base(i), name=n, W=w, B=b, swell=s, tier=t, bleeds=bl, hygiene=h, small=sm, shedder=sh,
                tumble=tu, handWash=hw, wrinkles=wr, dryTime=dt, dryerOnly=base(i) in DRYER_ONLY)

def baggable(i):
    """Bags take small items and, from v0.4, hand-wash items (GDD 5.3)."""
    return ITEMS[base(i)][7] or CARE[base(i)][1]

CFG = dict(lintAffectsFlexDark=True, smallItemLoss=True)

# ---------------------------------------------------------------- integer rules
def cycle_ms(W, B):
    """6 s + max(W,B)/15 s, in integer milliseconds, rounded half up."""
    return 6000 + (max(W, B) * 2000 + 15) // 30

def zone(W, B):
    """Fill zone from DRY values using integer thresholds (70% -> W63/B70, 90% -> W81/B90)."""
    if W > DRUM_W or B > DRUM_B: return "overfull"
    if W > 81 or B > 90: return "tight"
    if W >= 63 or B >= 70: return "good"
    return "light"

def is_jam(W, wet_tenths):
    return W > DRUM_W or wet_tenths > DRUM_WET_T

def par_seconds(m10, n_items, sum_cost_ms):
    """round_half_up( sum(cycle costs) + m * (3*items + 10) ) with m given in tenths."""
    return (sum_cost_ms + 100 * m10 * (3 * n_items + 10) + 500) // 1000

def stars_for(violations, jam, total_ms, par_s, loads, min_loads):
    """3 stars need par time AND no extra loads: a spare cycle can hide inside par on the early levels."""
    if jam: return 0
    sev = {s for _, s in violations}
    if "fatal" in sev: return 0
    if sev: return 1
    return 3 if total_ms <= par_s * 1000 and loads <= min_loads else 2

# ---------------------------------------------------------------- RNG (must match the JS reference in the GDD)
def fnv1a32(s):
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & M32
    return h

def mulberry32(seed):
    a = seed & M32
    def next_u32():
        nonlocal a
        a = (a + 0x6D2B79F5) & M32
        t = ((a ^ (a >> 15)) * (1 | a)) & M32
        t = ((t + (((t ^ (t >> 7)) * (61 | t)) & M32)) & M32) ^ t
        return (t ^ (t >> 14)) & M32
    return next_u32

def shuffle_ids(ids, level_seed):
    ids = list(ids)
    nxt = mulberry32(fnv1a32(f"{level_seed}:hamper"))
    for i in range(len(ids) - 1, 0, -1):
        j = (nxt() * (i + 1)) >> 32          # == floor(u32/2^32 * (i+1))
        ids[i], ids[j] = ids[j], ids[i]
    return ids

# ---------------------------------------------------------------- load evaluation
def evaluate(load, cfg=CFG):
    """load = {"items":[ids loose], "bags":[[ids],[ids]]}. Ids may be 'def' or 'def#n'."""
    loose = [it(i) for i in load.get("items", [])]
    bags = [[it(i) for i in b] for b in load.get("bags", [])]
    contents = loose + [x for b in bags for x in b]
    illegal = set()
    if len(bags) > MAX_BAGS_PER_LOAD: illegal.add("BAG_COUNT")
    for b in bags:
        if any(not (x["small"] or x["handWash"]) for x in b): illegal.add("BAG_NOT_SMALL")
        if sum(x["B"] for x in b) > BAG_CAP: illegal.add("BAG_CAPACITY")
    if not contents: illegal.add("EMPTY_LOAD")
    ids = [x["id"] for x in contents]
    if any("#" in i for i in ids) and len(ids) != len(set(ids)): illegal.add("DUPLICATE_ITEM")

    W = sum(x["W"] for x in contents) + BAG_W * len(bags)
    B = sum(x["B"] for x in contents) + BAG_B * len(bags)
    wet_t = sum(x["B"] * SWELL_T[x["swell"]] for x in contents) + BAG_B * 10 * len(bags)

    detail = []   # {rule, severity, ids}
    dirty_load = any(x["hygiene"] == "dirty" for x in contents)
    if not dirty_load:
        light = [x for x in contents if x["tier"] == "light"]
        dark = [x for x in contents if x["tier"] == "dark"]
        if light and any(x["bleeds"] for x in dark):
            detail.append(dict(rule="COLOR_BLEED", severity="fatal", ids=[x["id"] for x in light]))
        elif light and dark:
            detail.append(dict(rule="COLOR_DYE", severity="fatal", ids=[x["id"] for x in light]))
    else:
        for x in contents:
            if x["hygiene"] == "clean":
                if x["tier"] == "light":
                    detail.append(dict(rule="HYG_DIRTY_WITH_LIGHT", severity="fatal", ids=[x["id"]]))
                else:
                    detail.append(dict(rule="HYG_DIRTY_WITH_DARK", severity="major", ids=[x["id"]]))
        if any(x["shedder"] and x["hygiene"] == "dirty" for x in contents):
            for x in contents:
                if x["tier"] == "dark" and x["hygiene"] != "dirty":
                    if x["hygiene"] == "flex" and not cfg["lintAffectsFlexDark"]: continue
                    detail.append(dict(rule="COLOR_LINT", severity="minor", ids=[x["id"]]))
    if cfg["smallItemLoss"]:
        for x in loose:
            if x["small"]:
                detail.append(dict(rule="SMALL_LOOSE", severity="major", ids=[x["id"]]))
    for x in loose:   # v0.4, GDD 7.7 (no Tutorial 1-4 item is hand wash)
        if x["handWash"]:
            detail.append(dict(rule="WASH_HANDWASH_LOOSE", severity="major", ids=[x["id"]]))

    cost = cycle_ms(W, B)
    return dict(W=W, B=B, wetT=wet_t, wet=wet_t / 10, fill=round(max(W / DRUM_W, B / DRUM_B) * 100),
                zone=zone(W, B), jam=is_jam(W, wet_t), costMs=cost, cost=cost / 1000,
                detail=detail, viol=[(d["rule"], d["severity"]) for d in detail],
                illegal=sorted(illegal), nitems=len(contents))

# ---------------------------------------------------------------- per-item outcomes
TINT_RANK = {"none": 0, "lint": 1, "stained": 2, "smudged": 3, "greyBlue": 4, "pink": 5}

def consequences(load, level_seed, load_index, cfg=CFG):
    """Returns {instanceId: {shape, tint, ruined, ballooned}}. load_index is 0-based (Start presses so far)."""
    e = evaluate(load, cfg)
    contents = list(load.get("items", [])) + [i for b in load.get("bags", []) for i in b]
    out = {i: dict(shape="normal", tint="none", ruined=False, ballooned=e["jam"]) for i in contents}
    tint_for = {"COLOR_BLEED": "pink", "COLOR_DYE": "greyBlue", "HYG_DIRTY_WITH_LIGHT": "smudged",
                "HYG_DIRTY_WITH_DARK": "stained", "COLOR_LINT": "lint"}
    for d in e["detail"]:
        for i in d["ids"]:
            if d["rule"] in tint_for:
                t = tint_for[d["rule"]]
                if TINT_RANK[t] > TINT_RANK[out[i]["tint"]]: out[i]["tint"] = t
                if d["severity"] == "fatal": out[i]["ruined"] = True
            elif d["rule"] == "SMALL_LOOSE":
                u = mulberry32(fnv1a32(f"{level_seed}:{load_index}:{i}"))()
                out[i]["shape"] = "lost" if u < LOST_THRESHOLD else "stretched"
            elif d["rule"] == "WASH_HANDWASH_LOOSE":
                out[i]["texture"] = "snagged"   # v0.4; absent texture means none (GDD 13.1)
    return out

# ---------------------------------------------------------------- winter stage (v0.4): dryer, rack, clock
DRYER_WET_T, DRYER_GOOD_T, DRYER_HEAVY_T = 1600, 533, 1067          # GDD 6.6: drum 160 wet bulk; 1/3, 2/3 (round 2)
DRYER_BASE_MS = {"quick": 6000, "normal": 9000, "slow": 12000}       # GDD 9.5
DRYER_MS_PER_T, DRYER_EXTRA_MS_PER_T = 5, 40
RACK_SPOTS, RACK_CLIPS, RACK_LARGE_BULK = 8, 8, 20                   # GDD 6.6
RACK_DRY_MS = {"quick": 15000, "normal": 40000, "slow": 80000}       # GDD 9.6
DRY_RANK = {"quick": 0, "normal": 1, "slow": 2}
SHAPE_RANK = {"normal": 0, "stretched": 1, "shrunk": 2, "lost": 3}
TEXTURE_RANK = {"none": 0, "creased": 1, "pilled": 2, "snagged": 3}

def dryer_cost_ms(wet_t, slowest):
    return DRYER_BASE_MS[slowest] + DRYER_MS_PER_T * min(wet_t, DRYER_GOOD_T) + DRYER_EXTRA_MS_PER_T * max(0, wet_t - DRYER_GOOD_T)

def dryer_zone(wet_t):
    """good up to a third, heavy to two thirds, packed to full, 'over' beyond (refused)."""
    if wet_t > DRYER_WET_T: return "over"
    if wet_t > DRYER_HEAVY_T: return "packed"
    if wet_t > DRYER_GOOD_T: return "heavy"
    return "good"

def dryer_eval(run):
    """run = {"items":[ids loose], "bags":[[ids]]} in the dryer at its Start (GDD 7.8, 9.5)."""
    loose = [it(i) for i in run.get("items", [])]
    bags = [[it(i) for i in b] for b in run.get("bags", [])]
    contents = loose + [x for b in bags for x in b]
    illegal = set()
    if len(bags) > MAX_BAGS_PER_LOAD: illegal.add("BAG_COUNT")
    if not contents: illegal.add("EMPTY_LOAD")
    wet_t = sum(x["B"] * SWELL_T[x["swell"]] for x in contents) + BAG_B * 10 * len(bags)
    z = dryer_zone(wet_t)
    if z == "over": illegal.add("DRYER_CAPACITY"); z = "packed"
    slowest = max((x["dryTime"] for x in contents), key=DRY_RANK.get) if contents else "quick"
    detail = [dict(rule="DRY_NO_TUMBLE", severity="fatal", ids=[x["id"]]) for x in contents if x["tumble"] == "no"]
    detail += [dict(rule="DRY_SMALL_LOOSE", severity="major", ids=[x["id"]]) for x in loose if x["small"]]
    return dict(wetT=wet_t, zone=z, slowest=slowest, costMs=dryer_cost_ms(wet_t, slowest), damp=z == "packed",
                detail=detail, viol=[(d["rule"], d["severity"]) for d in detail], illegal=sorted(illegal))

def rack_spots(i):
    """0 = the peg hanger (small items), 2 = large (dry bulk over 20), else 1."""
    x = it(i)
    if x["small"]: return 0
    return 2 if x["B"] > RACK_LARGE_BULK else 1

def winter_par_seconds(makespan_ms, m10, n_items):
    """GDD 9.7: like 9.3 with 4 per item (each item is moved twice) and the schedule instead of the cost sum."""
    return (makespan_ms + 100 * m10 * (4 * n_items + 10) + 500) // 1000

def rack_peaks(hung):
    """hung = [(hangAt, dryAt, spots, clips)] -> peak spots and clips in use at any moment.
    Round 2: an item stays on the rack until the level ends, so nothing frees up once dry."""
    peak_s = peak_c = 0
    for t in sorted({h[0] for h in hung}):
        live = [h for h in hung if h[0] <= t]
        peak_s = max(peak_s, sum(h[2] for h in live)); peak_c = max(peak_c, sum(h[3] for h in live))
    return peak_s, peak_c

def winter_schedule(lv):
    """GDD 9.7: the par plan with zero decision time. Returns makespan, peaks and a per-wash timeline."""
    washer_free = dryer_free = 0
    hung, timeline = [], []
    for w in lv["winter"]["washes"]:
        e = evaluate(w["load"])
        ws, we = washer_free, washer_free + e["costMs"]
        for i in w["rack"]:
            hung.append((we, we + RACK_DRY_MS[it(i)["dryTime"]], rack_spots(i), 1 if rack_spots(i) == 0 else 0))
        if w["dryer"]:
            d = dryer_eval(w["dryer"])
            unload = max(we, dryer_free); ds, de = unload, unload + d["costMs"]; dryer_free = de
        else:
            d, unload, ds, de = None, we, None, None
        washer_free = unload
        timeline.append(dict(washStart=ws, washDone=we, unload=unload, dryerStart=ds, dryerDone=de))
    rack_end = max((h[1] for h in hung), default=0)
    peak_s, peak_c = rack_peaks(hung)
    return dict(makespanMs=max(dryer_free, rack_end, washer_free), peakSpots=peak_s, peakClips=peak_c,
                timeline=timeline)

class ReplayError(Exception):
    pass

def winter_replay(lv, events):
    """Re-simulates a winter run from its decision events (GDD 9.4, 13, 15) and scores it. Also replays the
    round-2 `parallel` levels (4-1 to 4-3): the same clock, no dryer and no rack, a finished wash is done."""
    winter = lv.get("winter") or dict(rack=False, washes=None)
    has_dryer = "winter" in lv
    where = {i: "hamper" for i in instance_ids(lv)}   # hamper|floor|drum|bag|washer|dryer|rack|done
    bag_of = {}                                        # item -> bag number, while where == "bag"
    bag_loc = {1: "slot", 2: "slot"}                   # slot|drum|washer|dryer
    shaken, damp = set(), set()
    washer = dict(running=False, doneAt=0)
    dryer = dict(running=False, doneAt=0, packed=False)
    washes, dryer_runs, rack_detail, hung = [], [], [], {}
    last, finish_at, jam_at, outcome, end_t = 0, None, None, None, None

    def in_bag(b): return [i for i, k in bag_of.items() if k == b and where[i] == "bag"]
    def wet(i):
        """A wet item the player can move now: in the open washer, the idle dryer, or a bag in either."""
        w_ = where[i]
        if w_ == "washer": return not washer["running"]
        if w_ == "dryer": return not dryer["running"]
        if w_ == "bag": return (bag_loc[bag_of[i]] == "washer" and not washer["running"]) or \
                               (bag_loc[bag_of[i]] == "dryer" and not dryer["running"])
        return False
    def take_out(i):
        if where[i] == "bag":
            b = bag_of.pop(i)
            if not in_bag(b) and bag_loc[b] in ("washer", "dryer"): bag_loc[b] = "slot"   # an emptied bag goes back
    def check_wait(ev, done_at):
        want = max(0, done_at - ev["t"])
        if ev["waitMs"] != want: raise ReplayError(f"waitMs {ev['waitMs']} at t={ev['t']}, expected {want}")
        return ev["t"] + want

    for ev in events:
        if outcome: raise ReplayError(f"event after levelEnd: {ev['type']}")
        if ev["t"] < last: raise ReplayError(f"event time went backwards at t={ev['t']}")
        last = ev["t"]
        ty = ev["type"]
        if ty == "place":
            i, to = ev["item"], ev["to"]
            if i not in where: raise ReplayError(f"unknown item {i}")
            if to in ("hamper", "floor", "drum", "bag:1", "bag:2"):
                if where[i] not in ("hamper", "floor", "drum", "bag") or (where[i] == "bag" and bag_loc[bag_of[i]] not in ("slot", "drum")):
                    raise ReplayError(f"{i} is wet or washed; it can only go to the dryer or rack")
                if to.startswith("bag:") and bag_loc[int(to[4])] not in ("slot", "drum"):
                    raise ReplayError(f"bag {to[4]} is not by the washer")
                take_out(i)
                if to.startswith("bag:"):
                    b = int(to[4]); where[i] = "bag"; bag_of[i] = b
                else:
                    where[i] = to
            elif to == "dryer":
                if not has_dryer: raise ReplayError("this level has no dryer")
                if not wet(i): raise ReplayError(f"{i} cannot go to the dryer now")
                take_out(i); where[i] = "dryer"
            elif to == "rack":
                if not winter["rack"]: raise ReplayError("this level has no rack")
                if not wet(i): raise ReplayError(f"{i} cannot go to the rack now")
                if it(i)["dryerOnly"]: raise ReplayError(f"{i} must go to the dryer")
                live = list(hung.values())   # round 2: rack items stay until the level ends
                sp = rack_spots(i)
                if sp and sum(h[1] for h in live) + sp > RACK_SPOTS: raise ReplayError("rack full")
                if not sp and sum(1 for h in live if h[1] == 0) + 1 > RACK_CLIPS: raise ReplayError("peg hanger full")
                if it(i)["wrinkles"] and i not in shaken:
                    rack_detail.append(dict(rule="RACK_WRINKLE", severity="minor", ids=[i]))
                take_out(i); where[i] = "rack"; hung[i] = (ev["t"] + RACK_DRY_MS[it(i)["dryTime"]], sp)
            else:
                raise ReplayError(f"unknown destination {to}")
        elif ty in ("bagToDrum", "bagFromDrum"):
            b = ev["bag"]
            if bag_loc[b] not in ("slot", "drum"): raise ReplayError(f"bag {b} is not by the washer")
            bag_loc[b] = "drum" if ty == "bagToDrum" else "slot"
        elif ty == "start":
            if washer["running"] or any(w_ == "washer" for w_ in where.values()) or "washer" in bag_loc.values():
                raise ReplayError("the washer is not empty")
            bags_in = [b for b in (1, 2) if bag_loc[b] == "drum"]
            load = {"items": [i for i, w_ in where.items() if w_ == "drum"], "bags": [in_bag(b) for b in bags_in]}
            e = evaluate(load)
            if e["illegal"]: raise ReplayError(f"illegal load at t={ev['t']}: {e['illegal']}")
            if ev["cycleCostMs"] != e["costMs"]: raise ReplayError("cycle cost mismatch")
            washes.append((load, e))
            for i in load["items"]: where[i] = "washer"
            for b in bags_in: bag_loc[b] = "washer"
            washer.update(running=True, doneAt=ev["t"] + e["costMs"])
            if e["jam"]: jam_at = ev["t"] + e["costMs"]
        elif ty == "unload":
            m = washer if ev["machine"] == "washer" else dryer
            if not m["running"]: raise ReplayError(f"the {ev['machine']} is not running")
            last = check_wait(ev, m["doneAt"])
            m["running"] = False
            if ev["machine"] == "washer" and not has_dryer:   # no dryer: a finished wash is done, bags go back
                for i, w_ in where.items():
                    if w_ == "washer": where[i] = "done"
                for b in (1, 2):
                    if bag_loc[b] == "washer":
                        for i in in_bag(b): bag_of.pop(i); where[i] = "done"
                        bag_loc[b] = "slot"
            if ev["machine"] == "dryer":
                inside = [i for i, w_ in where.items() if w_ == "dryer"] + [i for b in (1, 2) if bag_loc[b] == "dryer" for i in in_bag(b)]
                if dryer["packed"]:
                    damp.update(inside); shaken.difference_update(inside)   # damp: dry again, shake again
                else:
                    for i in inside:
                        bag_of.pop(i, None); where[i] = "done"
                    for b in (1, 2):
                        if bag_loc[b] == "dryer": bag_loc[b] = "slot"
        elif ty == "openBag":
            pass   # the bag popover; items then leave one by one (GDD 6.6)
        elif ty in ("bagToDryer", "bagFromDryer"):
            b = ev["bag"]
            if ty == "bagToDryer":
                if bag_loc[b] != "washer" or washer["running"] or dryer["running"]: raise ReplayError(f"bag {b} cannot go to the dryer")
                bag_loc[b] = "dryer"
            else:
                if bag_loc[b] != "dryer" or washer["running"] or dryer["running"]: raise ReplayError(f"bag {b} cannot leave the dryer")
                bag_loc[b] = "washer"
        elif ty == "shake":
            if not wet(ev["item"]): raise ReplayError(f"{ev['item']} is not wet")
            shaken.add(ev["item"])
        elif ty == "startDryer":
            if not has_dryer: raise ReplayError("this level has no dryer")
            if dryer["running"]: raise ReplayError("the dryer is running")
            bags_in = [b for b in (1, 2) if bag_loc[b] == "dryer"]
            run = {"items": [i for i, w_ in where.items() if w_ == "dryer"], "bags": [in_bag(b) for b in bags_in]}
            d = dryer_eval(run)
            if d["illegal"]: raise ReplayError(f"illegal dryer run: {d['illegal']}")
            if ev["dryerCostMs"] != d["costMs"]: raise ReplayError("dryer cost mismatch")
            dryer_runs.append((run, d))
            for i in run["items"] + [x for b in run["bags"] for x in b]: damp.discard(i)
            dryer.update(running=True, doneAt=ev["t"] + d["costMs"], packed=d["damp"])
        elif ty == "finish":
            if washer["running"] or any(w_ in ("hamper", "floor", "drum", "washer") for w_ in where.values()) \
               or any(bag_loc[b] in ("drum", "washer") and in_bag(b) for b in (1, 2)) \
               or any(in_bag(b) for b in (1, 2) if bag_loc[b] == "slot"):
                raise ReplayError("finish with items left to wash or dry")
            if not dryer["running"] and (any(w_ == "dryer" for w_ in where.values()) or "dryer" in bag_loc.values()):
                raise ReplayError("finish with a loaded dryer that was not started")
            if dryer["running"] and dryer["packed"]: raise ReplayError("finish while a packed run would come out damp")
            ends = [h[0] for h in hung.values()] + ([dryer["doneAt"]] if dryer["running"] else [])
            finish_at = check_wait(ev, max(ends, default=ev["t"]))
            last = finish_at
        elif ty == "levelEnd":
            if ev["outcome"] == "jam":
                if jam_at is None or ev["t"] != jam_at: raise ReplayError("jam levelEnd does not match a jammed wash")
            elif finish_at is None or ev["t"] != finish_at:
                raise ReplayError("levelEnd must follow finish at exactly t + waitMs")
            outcome, end_t = ev["outcome"], ev["t"]
        elif ty == "abandon":
            raise ReplayError("an abandoned run has no score to replay")
        elif ty in ("skipAnimation", "rulebook", "card", "pause", "resume"):
            pass
        else:
            raise ReplayError(f"unknown event {ty}")
    if not outcome: raise ReplayError("run has no levelEnd event")

    viol = [v for _, e in washes for v in e["viol"]] + [v for _, d in dryer_runs for v in d["viol"]] + \
           [(d["rule"], d["severity"]) for d in rack_detail]
    jam = outcome == "jam"
    n_washes = len(washes)
    stars = stars_for(viol, jam, end_t, lv["parSeconds"], n_washes, len(lv["loads"]))

    # Per-item outcomes (GDD 13.1, 13.6): washer channels per wash, then dryer and rack on top.
    out = {}
    for k, (load, _) in enumerate(washes):
        for i, o in consequences(load, lv["seed"], k).items(): out[i] = dict(o)
    def bump(i, key, val, rank):
        cur = out[i].get(key, "none" if key == "texture" else "normal")
        if rank[val] > rank[cur]: out[i][key] = val
    for _, d in dryer_runs:
        for x in d["detail"]:
            i = x["ids"][0]
            if x["rule"] == "DRY_NO_TUMBLE": bump(i, "shape", "shrunk", SHAPE_RANK); out[i]["ruined"] = True
            else: bump(i, "texture", "pilled", TEXTURE_RANK)
    for x in rack_detail: bump(x["ids"][0], "texture", "creased", TEXTURE_RANK)
    return dict(outcome=outcome, stars=stars, totalTimeMs=end_t, loads=n_washes,
                violations=sorted([list(v) for v in viol]),
                dryerRuns=[dict(wetBulkTenths=d["wetT"], zone=d["zone"], costMs=d["costMs"], damp=d["damp"]) for _, d in dryer_runs],
                consequences={i: out[i] for i in sorted(out)})

def plan_events(lv, step=700):
    """Plays a winter level's par plan the way a careful player would (GDD 9.7 order, `step` ms per action):
    load and start a wash, unload it, hang its rack items (shaking wrinkle-prone ones), move its dryer items in
    (unloading the previous dryer run first), start the dryer, then the next wash. Ends with Finish."""
    pool = {}
    for i in instance_ids(lv): pool.setdefault(base(i), []).append(i)
    take = lambda d: pool[d].pop(0)
    ev, t = [], 0
    bag_loc = {1: "slot", 2: "slot"}
    washer_done = dryer_done = None
    rack_ends = []
    def emit(**e):
        ev.append(dict(t=t, **e))
    for w in lv["winter"]["washes"]:
        loose = [take(d) for d in w["load"]["items"]]
        bags = []
        for contents in w["load"]["bags"]:
            b = next(k for k in (1, 2) if bag_loc[k] == "slot")
            bag_loc[b] = "drum"
            bags.append((b, [take(d) for d in contents]))
        for i in loose:
            t += step; emit(type="place", item=i, to="drum")
        for b, items in bags:
            for i in items:
                t += step; emit(type="place", item=i, to=f"bag:{b}")
            t += step; emit(type="bagToDrum", bag=b)
        t += step
        cost = evaluate({"items": loose, "bags": [x for _, x in bags]})["costMs"]
        emit(type="start", cycleCostMs=cost); washer_done = t + cost
        for b, _ in bags: bag_loc[b] = "washer"
        t += step; wait = max(0, washer_done - t); emit(type="unload", machine="washer", waitMs=wait); t += wait
        # which instances go where: rack by def id, dryer bags matched to washer bags by their remaining contents
        rack_defs = list(w["rack"])
        def hang(i):
            nonlocal t
            if it(i)["wrinkles"] and not lv.get("noShake"):
                t += step; emit(type="shake", item=i)
            t += step; emit(type="place", item=i, to="rack")
            rack_ends.append(t + RACK_DRY_MS[it(i)["dryTime"]])
        for i in list(loose):
            if base(i) in rack_defs:
                rack_defs.remove(base(i)); loose.remove(i); hang(i)
        for b, items in bags:
            out_ = [i for i in items if base(i) in rack_defs]
            if out_:
                t += step; emit(type="openBag", bag=b)
                for i in out_:
                    rack_defs.remove(base(i)); items.remove(i); hang(i)
            if not items: bag_loc[b] = "slot"
        if loose or any(items for _, items in bags):   # whatever is not hung goes to the dryer
            if dryer_done is not None:
                t += step; wait = max(0, dryer_done - t); emit(type="unload", machine="dryer", waitMs=wait); t += wait
                for k in (1, 2):
                    if bag_loc[k] == "dryer": bag_loc[k] = "slot"
                dryer_done = None
            for i in loose:
                t += step; emit(type="place", item=i, to="dryer")
            run_bags = []
            for b, items in bags:
                if items:
                    t += step; emit(type="bagToDryer", bag=b); bag_loc[b] = "dryer"; run_bags.append(items)
            t += step
            cost = dryer_eval({"items": loose, "bags": run_bags})["costMs"]
            emit(type="startDryer", dryerCostMs=cost); dryer_done = t + cost
    t += step
    wait = max(0, max(rack_ends + ([dryer_done] if dryer_done is not None else []), default=t) - t)
    emit(type="finish", waitMs=wait); t += wait
    emit(type="levelEnd", outcome="finished")
    return ev

def parallel_plan_events(lv, step=700):
    """Plays a parallel level's par solution with overlap (round 2): while a wash runs, fill the next load (loose
    items and bags), then open the washer (waiting only the remaining time) and start the next. Ends with Finish."""
    pool = {}
    for i in instance_ids(lv): pool.setdefault(base(i), []).append(i)
    take = lambda d: pool[d].pop(0)
    ev, t = [], 0
    bag_loc = {1: "slot", 2: "slot"}
    washer_done = None
    def emit(**e): ev.append(dict(t=t, **e))
    def unload():
        nonlocal t, washer_done
        t += step; wait = max(0, washer_done - t); emit(type="unload", machine="washer", waitMs=wait); t += wait
        for k in (1, 2):
            if bag_loc[k] == "washer": bag_loc[k] = "slot"
        washer_done = None
    for ld in lv["loads"]:
        loose = [take(d) for d in ld["items"]]
        filled = []
        for contents in ld["bags"]:
            b = next(k for k in (1, 2) if bag_loc[k] == "slot" and k not in [x for x, _ in filled])
            items = [take(d) for d in contents]
            for i in items:
                t += step; emit(type="place", item=i, to=f"bag:{b}")
            filled.append((b, items))
        if washer_done is not None: unload()   # the previous wash comes out; the drum is free again
        for i in loose:
            t += step; emit(type="place", item=i, to="drum")
        for b, _ in filled:
            t += step; emit(type="bagToDrum", bag=b); bag_loc[b] = "drum"
        t += step
        cost = evaluate({"items": loose, "bags": [x for _, x in filled]})["costMs"]
        emit(type="start", cycleCostMs=cost); washer_done = t + cost
        for b, _ in filled: bag_loc[b] = "washer"
    unload()
    t += step; emit(type="finish", waitMs=0)
    emit(type="levelEnd", outcome="finished")
    return ev

# ---------------------------------------------------------------- levels
def L(items, bags=None): return {"items": items, "bags": bags or []}

LEVELS = {}
def level(id, tutorial, seed, m10, loads, card=None, small=False, parallel=False):
    """`parallel` (round 2, 4-1 to 4-3): the washer runs in the background on the winter clock (9.4) with no
    dryer or rack; a finished wash is simply done. Par stays the classic sum-of-cycles formula (9.3)."""
    LEVELS[id] = dict(id=id, tutorial=tutorial, seed=seed, m10=m10, m=m10 / 10, loads=loads, card=card, small=small,
                      parallel=parallel)

level("1-1", 1, 11010, 16, [
  L(["tee_white", "shirt_white", "tee_mint"]),
  L(["tee_black", "tee_grey", "shirt_black"])], card="t1_sort")
level("1-2", 1, 11020, 16, [
  L(["tee_white", "shirt_white", "tee_mint", "shirt_pastel_blue"]),
  L(["tee_black", "shirt_navy", "trousers_black", "tee_red"])], card="t1_bleed")
level("1-3", 1, 11030, 16, [
  L(["shirt_pastel_yellow", "tee_white", "tee_beige", "shirt_white", "tee_mint"]),
  L(["tee_grey", "shirt_striped", "tee_black", "tee_red", "trousers_black", "shirt_navy"])])
level("2-1", 2, 12010, 14, [
  L(["jeans_blue"]*2 + ["hoodie_navy"]*2 + ["trousers_black"] + ["shirt_black"]*2 + ["tee_black"]),
  L(["jeans_blue"] + ["hoodie_navy"] + ["trousers_black"]*2 + ["shirt_black"] + ["tee_black"] + ["tee_grey"]*2)], card="t2_size")
level("2-2", 2, 12020, 14, [
  L(["hoodie_white", "tee_white", "tee_white", "shirt_pastel_blue", "tee_beige"]),
  L(["jeans_blue"]*2 + ["hoodie_navy"]*2 + ["trousers_black", "tee_red"]),
  L(["jeans_blue"]*2 + ["hoodie_navy"]*2 + ["trousers_black", "shirt_black"])])
level("2-3", 2, 12030, 14, [
  L(["hoodie_white"]*3 + ["tee_white"]*2 + ["shirt_white", "shirt_pastel_yellow", "tee_beige", "tee_mint"]),
  L(["hoodie_navy"]*2 + ["jeans_blue"]*3 + ["trousers_black"]),
  L(["puffer_navy", "tee_red", "tee_grey", "shirt_black"])])
level("3-1", 3, 13010, 13, [
  L(["duvet_white", "towel_white", "tee_white", "shirt_white", "tee_mint"]),
  L(["curtain_dark"] + ["towel_navy"]*2 + ["hoodie_navy"] + ["tee_black"]*2 + ["shirt_black"])], card="t3_household")
level("3-2", 3, 13020, 13, [
  L(["duvet_white", "towel_white", "towel_pastel", "tee_white", "shirt_pastel_blue"]),
  L(["sheet_dark", "towel_navy", "shirt_black", "tee_black", "jeans_blue", "trousers_black"]),
  L(["rag_grey", "rag_blue", "rag_white"])], card="t3_rags")
level("3-3", 3, 13030, 13, [
  L(["sheet_white", "towel_white", "towel_pastel", "tee_white", "shirt_white", "hoodie_white"]),
  L(["curtain_dark", "towel_navy", "towel_red", "shirt_black", "tee_black", "jeans_lightwash", "trousers_black"]),
  L(["rag_grey", "rag_blue", "rag_white", "jacket_white"]),
  L(["puffer_navy", "jacket_navy"])])
level("4-1", 4, 14010, 16, [
  L(["tee_white", "hoodie_white"], [["sock_white", "sock_white", "undies_white"]]),
  L(["jeans_blue", "shirt_black", "tee_black"], [["sock_black", "sock_black", "undies_black"]])], card="t4_bags", small=True, parallel=True)
level("4-2", 4, 14020, 13, [
  L(["tee_white", "hoodie_white", "sheet_white"], [["undies_white", "undies_white", "sock_white", "sock_white"]]),
  L(["hoodie_navy", "jeans_blue", "shirt_black"], [["undies_black", "sock_black", "sock_black", "sock_worn_navy", "sock_worn_navy"]]),
  L(["rag_grey", "rag_blue", "jacket_white", "jeans_lightwash", "trousers_black"], [["undies_worn"]])], small=True, parallel=True)
level("4-3", 4, 14030, 12, [
  L(["duvet_white", "hoodie_white", "tee_white"], [["sock_white", "sock_white", "undies_white"]]),
  L(["curtain_dark", "shirt_black", "tee_red", "towel_navy", "jeans_lightwash"], [["sock_black", "sock_black", "sock_black", "sock_black", "undies_black", "undies_black"]]),
  L(["rag_grey", "rag_blue", "rag_white", "jacket_white"]),
  L(["puffer_navy", "trousers_black"], [["sock_worn_navy", "sock_worn_navy"]])], small=True, parallel=True)

# ---- winter stage (v0.4, GDD 12.8, 12.9): each wash carries its drying plan (dryer run + rack)
def Wash(load, dryer=None, rack=None): return dict(load=load, dryer=dryer, rack=rack or [])

def winter_level(id, tutorial, seed, m10, washes, card=None, small=False, rack=True):
    LEVELS[id] = dict(id=id, tutorial=tutorial, seed=seed, m10=m10, m=m10 / 10, loads=[w["load"] for w in washes],
                      card=card, small=small, winter=dict(washes=washes, rack=rack))

winter_level("5-1", 5, 15010, 16, [   # round 2: one tee fewer per wash, so each dries in a third of the 160 dryer
  Wash(L(["hoodie_white", "towel_white", "towel_pastel", "tee_white"]),
       L(["hoodie_white", "towel_white", "towel_pastel", "tee_white"])),
  Wash(L(["jeans_blue", "hoodie_navy", "towel_navy", "tee_black"]),
       L(["jeans_blue", "hoodie_navy", "towel_navy", "tee_black"]))], card="t5_dryer", rack=False)
winter_level("5-2", 5, 15020, 14, [
  Wash(L(["hoodie_white", "towel_white", "tee_white", "sport_tee_white"]),
       L(["hoodie_white", "towel_white", "tee_white"]), ["sport_tee_white"]),
  Wash(L(["jeans_blue", "towel_navy", "leggings_black", "sport_tee_black"], [["beanie_navy", "sock_black", "sock_black"]]),
       L(["jeans_blue", "towel_navy"], [["sock_black", "sock_black"]]), ["leggings_black", "sport_tee_black", "beanie_navy"])],
  card="t5_rack", small=True)
winter_level("5-3", 5, 15030, 13, [
  Wash(L(["blouse_rayon", "shirt_white", "shirt_pastel_blue", "sheet_white", "tee_beige"]),
       L(["sheet_white", "tee_beige", "shirt_white", "shirt_pastel_blue"]), ["blouse_rayon"]),
  Wash(L(["shirt_navy", "trousers_black", "fleece_navy", "jeans_blue", "hoodie_navy", "sport_tee_black"]),
       L(["jeans_blue", "hoodie_navy", "trousers_black", "shirt_navy"]), ["fleece_navy", "sport_tee_black"])],
  card="t5_shake")
winter_level("6-1", 6, 16010, 14, [
  Wash(L(["tee_white", "towel_white", "shirt_white"], [["sweater_wool_cream"], ["blouse_silk"]]),
       L(["towel_white", "tee_white", "shirt_white"]), ["sweater_wool_cream", "blouse_silk"]),
  Wash(L(["jeans_blue", "hoodie_navy", "tee_black", "towel_navy"]),
       L(["jeans_blue", "hoodie_navy", "tee_black", "towel_navy"]))], card="t6_handwash")
winter_level("6-2", 6, 16020, 13, [
  Wash(L(["jeans_blue", "leggings_black", "fleece_navy", "towel_navy", "shirt_black"],
         [["sweater_wool_grey"], ["tights_black", "sock_black", "sock_black"]]),
       L(["jeans_blue", "towel_navy", "shirt_black"], [["sock_black", "sock_black"]]),
       ["sweater_wool_grey", "tights_black", "leggings_black", "fleece_navy"]),
  Wash(L(["sheet_white", "tee_white", "sport_tee_white", "towel_pastel"], [["sock_white", "sock_white", "undies_white"]]),
       L(["sheet_white", "towel_pastel"], [["sock_white", "sock_white", "undies_white"]]), ["sport_tee_white", "tee_white"])],
  small=True)
winter_level("6-3", 6, 16030, 12, [
  Wash(L(["tee_white", "hoodie_white", "shirt_white"], [["sweater_wool_cream"], ["blouse_silk", "sock_white", "sock_white"]]),
       L(["tee_white", "hoodie_white", "shirt_white"], [["sock_white", "sock_white"]]), ["sweater_wool_cream", "blouse_silk"]),
  Wash(L(["flannel_red", "jeans_blue", "towel_navy", "jacket_navy", "leggings_black", "sport_tee_black"], [["beanie_navy", "sock_black", "sock_black"]]),
       L(["jeans_blue", "towel_navy", "jacket_navy"], [["sock_black", "sock_black"]]), ["leggings_black", "sport_tee_black", "beanie_navy", "flannel_red"]),
  Wash(L(["rag_grey", "rag_blue", "rag_white", "jacket_white"]),
       L(["rag_grey", "rag_blue", "rag_white", "jacket_white"])),
  Wash(L(["puffer_navy"]), L(["puffer_navy"]))], small=True)

WINTER = [lid for lid, lv in LEVELS.items() if "winter" in lv]
PARALLEL = [lid for lid, lv in LEVELS.items() if lv.get("parallel")]

EXPECTED_PAR = {"1-1": 59, "1-2": 70, "1-3": 85, "2-1": 104, "2-2": 116, "2-3": 126,
                "3-1": 81, "3-2": 95, "3-3": 126, "4-1": 85, "4-2": 123, "4-3": 139,
                "5-1": 105, "5-2": 133, "5-3": 119, "6-1": 153, "6-2": 187, "6-3": 202}
EXPECTED_MIN_LOADS = {"1-1": 2, "1-2": 2, "1-3": 2, "2-1": 2, "2-2": 3, "2-3": 3,
                      "3-1": 2, "3-2": 3, "3-3": 4, "4-1": 2, "4-2": 3, "4-3": 4,
                      "5-1": 2, "5-2": 2, "5-3": 2, "6-1": 2, "6-2": 2, "6-3": 4}

NO_REUSE_43 = [L(["duvet_white", "hoodie_white", "tee_white"], [["sock_white", "sock_white", "undies_white"]]),
               L(["curtain_dark", "shirt_black", "tee_red", "towel_navy", "jeans_lightwash"],
                 [["sock_black", "sock_black", "sock_black", "sock_black", "undies_black", "undies_black", "sock_worn_navy", "sock_worn_navy"]]),
               L(["rag_grey", "rag_blue", "rag_white", "jacket_white"]),
               L(["puffer_navy", "trousers_black"])]

def level_items(lv):
    c = Counter()
    for ld in lv["loads"]:
        c.update(ld["items"])
        for b in ld["bags"]: c.update(b)
    return c

def par_of(lv):
    """(load evals, item count, ms, par). The ms is the cycle-cost sum (9.3), or the schedule makespan in winter (9.7)."""
    evs = [evaluate(ld) for ld in lv["loads"]]
    n = sum(level_items(lv).values())
    if "winter" in lv:
        span = winter_schedule(lv)["makespanMs"]
        return evs, n, span, winter_par_seconds(span, lv["m10"], n)
    cost_ms = sum(e["costMs"] for e in evs)
    return evs, n, cost_ms, par_seconds(lv["m10"], n, cost_ms)

for _lv in LEVELS.values():
    _lv["parSeconds"] = par_of(_lv)[3]

def instance_ids(lv):
    """Instance ids defId#n in levels.json item order, counts ascending."""
    out = []
    for k, v in level_items(lv).items():
        out += [f"{k}#{n}" for n in range(1, v + 1)]
    return out

# ---------------------------------------------------------------- minimum-load solver (auto-bagging)
def auto_load(ids):
    small = [i for i in ids if baggable(i)]
    big = [i for i in ids if not baggable(i)]
    nb = math.ceil(sum(ITEMS[i][2] for i in small) / BAG_CAP) if small else 0
    bags = [[] for _ in range(nb)]
    for i in sorted(small, key=lambda x: -ITEMS[x][2]):
        for b in bags:
            if sum(ITEMS[j][2] for j in b) + ITEMS[i][2] <= BAG_CAP:
                b.append(i); break
        else:
            bags.append([i])   # a 12-bulk sweater can leave no room; never drop an item
    return {"items": big, "bags": bags}

def valid_load(ids):
    e = evaluate(auto_load(ids))
    return (not e["jam"]) and (not e["viol"]) and (not e["illegal"])

def min_loads(lv, limit):
    items = sorted(level_items(lv).elements(), key=lambda i: -(ITEMS[i][2] * SWELL_T[ITEMS[i][3]]))
    seen = set()
    def rec(idx, loads):
        key = (idx, tuple(sorted(tuple(sorted(l)) for l in loads)))
        if key in seen: return False
        seen.add(key)
        if idx == len(items): return True
        x = items[idx]; tried = set()
        for l in loads:
            sig = tuple(sorted(l))
            if sig in tried: continue
            tried.add(sig); l.append(x)
            if valid_load(l) and rec(idx + 1, loads): return True
            l.pop()
        if len(loads) < limit:
            loads.append([x])
            if valid_load(loads[-1]) and rec(idx + 1, loads): return True
            loads.pop()
        return False
    return rec(0, [])

# ---------------------------------------------------------------- trap tests
def T(items, bags=None): return L(items, bags)
TRAPS = [
 ("1-2 red tee with lights", T(["tee_red", "tee_white", "shirt_white"]), {("COLOR_BLEED", "fatal")}, False),
 ("1-3 grey tee with lights", T(["tee_grey", "tee_white"]), {("COLOR_DYE", "fatal")}, False),
 ("1-3 striped shirt with lights", T(["shirt_striped", "shirt_white"]), {("COLOR_DYE", "fatal")}, False),
 ("2-2 dark topping up lights", T(["hoodie_white", "tee_white", "tee_black"]), {("COLOR_DYE", "fatal")}, False),
 ("2-3 puffer + hoodie x2 + trousers", T(["puffer_navy", "hoodie_navy", "hoodie_navy", "trousers_black"]), set(), True),
 ("2-1 all darks in one load", T(["jeans_blue"]*3 + ["hoodie_navy"]*3 + ["trousers_black"]*3), set(), True),
 ("3-2 white rag in lights", T(["rag_white", "tee_white", "towel_white"]), {("HYG_DIRTY_WITH_LIGHT", "fatal")}, False),
 ("3-2 rag in clean darks", T(["rag_grey", "shirt_black", "towel_navy"]), {("HYG_DIRTY_WITH_DARK", "major")}, False),
 ("3-2 rags with jeans (grey/blue only)", T(["rag_grey", "rag_blue", "jeans_blue"]), set(), False),
 ("3-2 white rag with jeans (lint)", T(["rag_white", "rag_grey", "jeans_blue"]), {("COLOR_LINT", "minor")}, False),
 ("3-2 white rag with white jacket", T(["rag_white", "jacket_white"]), set(), False),
 ("3-3 light-wash jeans in lights", T(["jeans_lightwash", "tee_white"]), {("COLOR_DYE", "fatal")}, False),
 ("3-3 white jacket in lights", T(["jacket_white", "tee_white"]), {("HYG_DIRTY_WITH_LIGHT", "fatal")}, False),
 ("3-3 red towel in lights", T(["towel_red", "towel_white"]), {("COLOR_BLEED", "fatal")}, False),
 ("3-3 white towel in darks", T(["towel_white", "towel_navy"]), {("COLOR_DYE", "fatal")}, False),
 ("3-3 jacket_navy in clean darks (jam)", T(["curtain_dark", "towel_navy", "towel_red", "shirt_black", "tee_black", "jeans_lightwash", "trousers_black", "jacket_navy"]), set(), True),
 ("3-3 puffer in dirty load (lint; round 2: the lighter puffer no longer jams it)", T(["puffer_navy", "rag_grey", "rag_blue", "rag_white", "jacket_white"]), {("COLOR_LINT", "minor")}, False),
 ("3-3 jeans with white rag (lint)", T(["rag_grey", "rag_blue", "rag_white", "jacket_white", "jeans_lightwash"]), {("COLOR_LINT", "minor")}, False),
 ("4-1 loose sock", T(["sock_white", "tee_white"]), {("SMALL_LOOSE", "major")}, False),
 ("4-2 underwear in dirty load", T(["rag_grey", "undies_black"]), {("HYG_DIRTY_WITH_DARK", "major"), ("SMALL_LOOSE", "major")}, False),
 ("4-2 mixed-color bag", T(["tee_white"], [["sock_white", "sock_black"]]), {("COLOR_DYE", "fatal")}, False),
 ("4-2 worn socks loose in dirty load", T(["rag_grey", "sock_worn_navy"]), {("SMALL_LOOSE", "major")}, False),
 ("4-2 worn underwear bagged in the dirty load", T(["rag_grey", "rag_blue"], [["undies_worn"]]), set(), False),
 ("4-2 worn underwear bagged in a clean dark load", T(["shirt_black"], [["undies_worn", "undies_black"]]), set(), False),
 ("4-2 worn underwear bagged with lights", T(["tee_white"], [["undies_worn"]]), {("COLOR_DYE", "fatal")}, False),
 ("4-2 worn underwear loose", T(["rag_grey", "undies_worn"]), {("SMALL_LOOSE", "major")}, False),
 ("empty bag in drum with one tee (counts W2 B2, no violation)", T(["tee_white"], [[]]), set(), False),
]
ILLEGAL_TESTS = [
 ("bag over capacity", T(["tee_white"], [["undies_white"]*7]), ["BAG_CAPACITY"]),
 ("three bags", T(["tee_white"], [["sock_white"], ["sock_white"], ["sock_white"]]), ["BAG_COUNT"]),
 ("non-small item in a bag", T(["tee_white"], [["tee_white"]]), ["BAG_NOT_SMALL"]),
 ("three bags each over capacity reports each code once", T(["tee_white"], [["undies_white"]*7]*3), ["BAG_CAPACITY", "BAG_COUNT"]),
 ("empty drum", T([]), ["EMPTY_LOAD"]),
 ("duplicate instance", T(["tee_white#1", "tee_white#1"]), ["DUPLICATE_ITEM"]),
]

STAR_CASES = [  # (violations, jam, totalMs, parSeconds, loads, minLoads, expected stars)
 ([], False, 59000, 59, 2, 2, 3), ([], False, 59001, 59, 2, 2, 2), ([], False, 1, 59, 2, 2, 3),
 ([], False, 1, 59, 3, 2, 2), ([], False, 59001, 59, 3, 2, 2), ([], False, 1, 59, 1, 2, 3),
 ([("COLOR_LINT", "minor")], False, 1000, 59, 2, 2, 1), ([("SMALL_LOOSE", "major")], False, 1000, 59, 2, 2, 1),
 ([("COLOR_LINT", "minor"), ("SMALL_LOOSE", "major")], False, 1000, 59, 2, 2, 1),
 ([("COLOR_DYE", "fatal")], False, 1000, 59, 2, 2, 0), ([("COLOR_DYE", "fatal"), ("SMALL_LOOSE", "major")], False, 1000, 59, 2, 2, 0),
 ([], True, 1000, 59, 2, 2, 0), ([("COLOR_LINT", "minor")], True, 1000, 59, 2, 2, 0),
]

ZONE_CASES = [(62, 69, "light"), (63, 0, "good"), (0, 70, "good"), (81, 90, "good"), (82, 0, "tight"),
              (0, 91, "tight"), (90, 100, "tight"), (91, 0, "overfull"), (0, 101, "overfull"), (0, 0, "light")]
JAM_CASES = [(90, 1000, False), (91, 0, True), (0, 1000, False), (0, 1001, True), (90, 1001, True)]
COST_CASES = [(13, 16), (60, 60), (80, 80), (90, 100), (6, 6), (22, 58), (7, 0), (0, 8)]

# ---- winter cases (v0.4, GDD 21)
WINTER_WASH_TRAPS = [
 ("6-1 wool sweater loose in the washer", T(["tee_white", "sweater_wool_cream"]), {("WASH_HANDWASH_LOOSE", "major")}, []),
 ("6-1 wool sweater in a bag", T(["tee_white"], [["sweater_wool_cream"]]), set(), []),
 ("6-2 tights loose: small and hand wash", T(["jeans_blue", "tights_black"]), {("SMALL_LOOSE", "major"), ("WASH_HANDWASH_LOOSE", "major")}, []),
 ("6-2 leggings are not hand wash: a bag refuses them", T(["jeans_blue"], [["leggings_black"]]), set(), ["BAG_NOT_SMALL"]),
 ("6-3 red flannel with lights", T(["flannel_red", "tee_white"]), {("COLOR_BLEED", "fatal")}, []),
 ("6-3 silk blouse bagged with white socks", T(["tee_white"], [["blouse_silk", "sock_white", "sock_white"]]), set(), []),
]
DRYER_CASES = [
 ("5-2 leggings in the dryer", T(["jeans_blue", "towel_navy", "leggings_black"]), {("DRY_NO_TUMBLE", "fatal")}, []),
 ("5-2 unopened bag with the beanie", T(["jeans_blue"], [["beanie_navy", "sock_black", "sock_black"]]), {("DRY_NO_TUMBLE", "fatal")}, []),
 ("5-2 socks loose in the dryer", T(["jeans_blue", "sock_black", "sock_black"]), {("DRY_SMALL_LOOSE", "major")}, []),
 ("socks bagged in the dryer", T(["jeans_blue"], [["sock_black", "sock_black"]]), set(), []),
 ("5-1 both washes in one run (heavy)", T(["hoodie_white", "towel_white", "towel_pastel", "tee_white",
                                          "jeans_blue", "hoodie_navy", "towel_navy", "tee_black"]), set(), []),
 ("6-3 puffer alone: just under a third", T(["puffer_navy"]), set(), []),
 ("6-3 puffer with the navy jacket (heavy)", T(["puffer_navy", "jacket_navy"]), set(), []),
 ("polyester only: quick base", T(["sport_tee_black", "sport_tee_white", "fleece_navy"]), set(), []),
 ("packed: 147.2 wet comes out damp", T(["jeans_blue"] * 4 + ["hoodie_navy"] * 4 + ["towel_navy"]), set(), []),
 ("over full is illegal", T(["duvet_white"] * 5), set(), ["DRYER_CAPACITY"]),
 ("three bags", T(["tee_white"], [["sock_white"], ["sock_white"], ["sock_white"]]), set(), ["BAG_COUNT"]),
 ("empty dryer", T([]), set(), ["EMPTY_LOAD"]),
]
DRYER_COST_CASES = [(0, "quick"), (530, "slow"), (533, "slow"), (534, "slow"), (1056, "slow"), (1067, "normal"),
                    (1068, "normal"), (1600, "quick")]
DRYER_ZONE_CASES = [(533, "good"), (534, "heavy"), (1067, "heavy"), (1068, "packed"), (1600, "packed"), (1601, "over")]
RACK_SPOT_CASES = [("tee_white", 1), ("sheet_white", 2), ("puffer_navy", 2), ("sock_black", 0), ("beanie_navy", 0),
                   ("sweater_wool_grey", 1), ("towel_navy", 1)]

# An inline level for the packed-dryer replay fixture (not one of the 18): two dark washes dried together is
# packed (damp); one hoodie then goes to the rack and the rest is dried again (heavy).
_PACKED_WASH = ["jeans_blue", "jeans_blue", "hoodie_navy", "tee_black", "tee_black"]
PACKED_LEVEL = dict(id="x-packed", tutorial=5, seed=19990, m10=14, m=1.4, card=None, small=False,
                    loads=[L(_PACKED_WASH), L(_PACKED_WASH)],
                    winter=dict(rack=True, washes=[Wash(L(_PACKED_WASH), L(_PACKED_WASH)),
                                                   Wash(L(_PACKED_WASH), L(_PACKED_WASH))]))
PACKED_LEVEL["parSeconds"] = par_of(PACKED_LEVEL)[3]

# Mistake runs: (name, level, rack plan per wash (def ids; the rest goes to the dryer), shake?, expected violations)
WINTER_MISTAKES = [
 ("5-2 leggings in the dryer", "5-2", [["sport_tee_white"], ["sport_tee_black", "beanie_navy"]], True, [("DRY_NO_TUMBLE", "fatal")]),
 ("5-2 beanie left in the sock bag", "5-2", [["sport_tee_white"], ["leggings_black", "sport_tee_black"]], True, [("DRY_NO_TUMBLE", "fatal")]),
 ("5-3 hung without shaking", "5-3", [["blouse_rayon", "shirt_white"], ["fleece_navy", "sport_tee_black"]], False, [("RACK_WRINKLE", "minor")]),
 ("6-1 sweater in the dryer", "6-1", [["blouse_silk"], []], True, [("DRY_NO_TUMBLE", "fatal")]),
]

def packed_events():
    """Wash twice, hold both in the dryer, dry once (packed, damp), hang a hoodie, dry again (heavy), finish."""
    ids = instance_ids(PACKED_LEVEL)
    # instance order is jeans#1..4, hoodie#1..2, tee#1..4; split each wash by def
    by = lambda d: [i for i in ids if base(i) == d]
    w1 = by("jeans_blue")[:2] + by("hoodie_navy")[:1] + by("tee_black")[:2]
    w2 = by("jeans_blue")[2:] + by("hoodie_navy")[1:] + by("tee_black")[2:]
    ev, t = [], 0
    def emit(**e): ev.append(dict(t=t, **e))
    for w in (w1, w2):
        for i in w:
            t += 500; emit(type="place", item=i, to="drum")
        t += 500; c = evaluate(L(w))["costMs"]; emit(type="start", cycleCostMs=c); done = t + c
        t += 500; wait = max(0, done - t); emit(type="unload", machine="washer", waitMs=wait); t += wait
        for i in w:
            t += 500; emit(type="place", item=i, to="dryer")
    t += 500; d = dryer_eval(L(w1 + w2)); emit(type="startDryer", dryerCostMs=d["costMs"]); done = t + d["costMs"]
    t += 500; emit(type="unload", machine="dryer", waitMs=max(0, done - t)); t += max(0, done - t)
    towel = by("hoodie_navy")[0]   # the item hung to make room (a hoodie; slow on the rack)
    t += 500; emit(type="place", item=towel, to="rack")
    rest = [i for i in w1 + w2 if i != towel]
    t += 500; d2 = dryer_eval(L(rest)); emit(type="startDryer", dryerCostMs=d2["costMs"])
    end = max(t + d2["costMs"], t - 500 + RACK_DRY_MS["slow"])
    t += 500; emit(type="finish", waitMs=max(0, end - t)); t += max(0, end - t)
    emit(type="levelEnd", outcome="finished")
    return ev

def with_rack(lv, rack_by_wash, shake=True):
    """A copy of a winter level whose drying plan hangs `rack_by_wash[k]` (def ids) after wash k; everything else
    from that wash goes to the dryer. Used to build mistake runs with plan_events."""
    washes = []
    for w, rack in zip(lv["winter"]["washes"], rack_by_wash):
        washes.append(Wash(w["load"], w["dryer"], list(rack)))
    return dict(lv, winter=dict(lv["winter"], washes=washes), noShake=not shake)

# ---------------------------------------------------------------- reporting
def main():
    ok = True
    def fail(msg):
        nonlocal ok; ok = False; print("  FAIL:", msg)

    print("=== PAR SOLUTIONS (integer math) ===")
    for lid, lv in LEVELS.items():
        evs, n, cost_ms, par = par_of(lv)
        print(f"{lid}: items={n} loads={len(evs)} cycleSum={cost_ms/1000:.3f}s par={par}s (m={lv['m']})")
        for k, e in enumerate(evs):
            tag = "" if not (e["viol"] or e["illegal"]) else f"  VIOL {e['viol']} ILLEGAL {e['illegal']}"
            print(f"    load{k+1}: W={e['W']:>3} B={e['B']:>3} wet={e['wet']:>6} fill={e['fill']:>3}% zone={e['zone']:<7} cost={e['costMs']}ms items={e['nitems']}{tag}")
            if e["viol"] or e["illegal"]: fail(f"{lid} load{k+1} has violations/illegal")
            if e["jam"]: fail(f"{lid} load{k+1} jams")
        if par != EXPECTED_PAR[lid]: fail(f"{lid} par {par} != expected {EXPECTED_PAR[lid]}")
        small_present = any(ITEMS[i][7] for i in level_items(lv))
        if small_present != lv["small"]: fail(f"{lid} small flag mismatch")
        if len(evs) != EXPECTED_MIN_LOADS[lid]: fail(f"{lid} solution length != expected min loads")
        if len(evs) > 1:
            if min_loads(lv, len(evs) - 1): fail(f"{lid} solvable in {len(evs)-1} loads (not minimal)")
            else: print(f"    minimal: no valid partition into {len(evs)-1} loads (proved)")

    print("\n=== TRAP TESTS ===")
    for name, ld, exp, jam in TRAPS:
        e = evaluate(ld); got = set(e["viol"])
        good = got == exp and e["jam"] == jam and not e["illegal"]
        print(f"  {'ok ' if good else 'BAD'} {name}: viol={sorted(got)} jam={e['jam']} (W={e['W']} B={e['B']} wet={e['wet']})")
        if not good: fail(name)
    print("\n=== ILLEGAL-STATE TESTS (each code reported once) ===")
    for name, ld, exp in ILLEGAL_TESTS:
        e = evaluate(ld); good = e["illegal"] == sorted(exp)
        print(f"  {'ok ' if good else 'BAD'} {name}: {e['illegal']}")
        if not good: fail(name)

    print("\n=== FLAG: lintAffectsFlexDark=False keeps par solutions valid ===")
    cfg2 = dict(CFG, lintAffectsFlexDark=False)
    for lid, lv in LEVELS.items():
        for ld in lv["loads"]:
            if evaluate(ld, cfg2)["viol"]: fail(f"{lid} invalid with flag off")
    print("  ok")

    print("\n=== BAGS ===")
    for lid, lv in LEVELS.items():
        print(f"  {lid}: bags used by reusable par solution = {sum(len(ld['bags']) for ld in lv['loads'])}")
    evs = [evaluate(x) for x in NO_REUSE_43]
    nb = sum(len(x["bags"]) for x in NO_REUSE_43)
    good = nb <= 2 and all(not e["viol"] and not e["jam"] and not e["illegal"] for e in evs)
    print(f"  4-3 no-reuse alternative: bags={nb}, valid={good}")
    if not good: fail("4-3 no-reuse alternative invalid")

    print("\n=== ZONES / JAM / COST / STARS ===")
    for W, B, z in ZONE_CASES:
        if zone(W, B) != z: fail(f"zone({W},{B}) = {zone(W,B)} != {z}")
    for W, wt, j in JAM_CASES:
        if is_jam(W, wt) != j: fail(f"is_jam({W},{wt})")
    for v, j, t, p, n, mn, st in STAR_CASES:
        if stars_for(v, j, t, p, n, mn) != st: fail(f"stars {v} jam={j} t={t} par={p} loads={n}/{mn}")
    print("  ok" if ok else "  (see failures)")

    print("\n=== WINTER STAGE (v0.4) ===")
    for lid in WINTER:
        lv = LEVELS[lid]; washes = lv["winter"]["washes"]
        s = winter_schedule(lv)
        print(f"{lid}: makespan={s['makespanMs']}ms rack peak spots={s['peakSpots']}/{RACK_SPOTS} clips={s['peakClips']}/{RACK_CLIPS} par={lv['parSeconds']}s")
        if s["peakSpots"] > RACK_SPOTS or s["peakClips"] > RACK_CLIPS: fail(f"{lid} par plan overfills the rack")
        if not lv["winter"]["rack"] and any(w["rack"] for w in washes): fail(f"{lid} has no rack but the plan uses it")
        for k, w in enumerate(washes):
            washed = Counter(w["load"]["items"] + [i for b in w["load"]["bags"] for i in b])
            dry = w["dryer"] or L([])
            dried = Counter(dry["items"] + [i for b in dry["bags"] for i in b] + w["rack"])
            if washed != dried: fail(f"{lid} wash {k+1}: dryer + rack != the wash")
            for db in dry["bags"]:   # a dryer bag is what is left of one washer bag
                if not any(not (Counter(db) - Counter(wb)) for wb in w["load"]["bags"]): fail(f"{lid} wash {k+1}: dryer bag {db} is not from a washer bag")
            if w["dryer"]:
                d = dryer_eval(w["dryer"])
                tl = s["timeline"][k]
                print(f"    wash{k+1} {tl['washStart']}-{tl['washDone']} unload {tl['unload']} | dryer {tl['dryerStart']}-{tl['dryerDone']} "
                      f"wet={d['wetT']/10} {d['zone']} {d['slowest']} cost={d['costMs']}ms | rack {w['rack']}")
                if d["viol"] or d["illegal"]: fail(f"{lid} wash {k+1} dryer run {d['viol']} {d['illegal']}")
                if d["zone"] != "good": fail(f"{lid} wash {k+1} dryer run is {d['zone']}, par plans dry a third full")
            else:
                print(f"    wash{k+1} rack {w['rack']}")
        r = winter_replay(lv, plan_events(lv))
        print(f"    par plan played at 0.7 s/action: {r['totalTimeMs']}ms, {r['stars']} stars, violations {r['violations']}")
        if r["stars"] != 3: fail(f"{lid} par plan does not earn 3 stars when played")
    for name, ld, exp, illegal in WINTER_WASH_TRAPS:
        e = evaluate(ld); good = set(e["viol"]) == exp and e["illegal"] == sorted(illegal) and not e["jam"]
        print(f"  {'ok ' if good else 'BAD'} washer: {name}: {sorted(e['viol'])} {e['illegal']}")
        if not good: fail(name)
    for name, ld, exp, illegal in DRYER_CASES:
        d = dryer_eval(ld); good = set(d["viol"]) == exp and d["illegal"] == sorted(illegal)
        print(f"  {'ok ' if good else 'BAD'} dryer: {name}: {sorted(set(d['viol']))} {d['illegal']} wet={d['wetT']/10} {d['zone']} {d['costMs']}ms")
        if not good: fail(name)
    for wt, z in DRYER_ZONE_CASES:
        if dryer_zone(wt) != z: fail(f"dryer_zone({wt}) != {z}")
    if dryer_cost_ms(530, "slow") != 14650 or dryer_cost_ms(1056, "slow") != 35585: fail("GDD 9.5 dryer cost examples")
    for i, sp in RACK_SPOT_CASES:
        if rack_spots(i) != sp: fail(f"rack_spots({i}) != {sp}")
    r = winter_replay(PACKED_LEVEL, packed_events())
    print(f"  packed scenario: runs {[(x['zone'], x['damp']) for x in r['dryerRuns']]}, {r['stars']} stars")
    if [x["damp"] for x in r["dryerRuns"]] != [True, False]: fail("packed run should come out damp, then dry")
    for name, lv, rack, shake, want in WINTER_MISTAKES:
        m = with_rack(LEVELS[lv], rack, shake)
        r = winter_replay(m, plan_events(m))
        good = sorted(set(map(tuple, r["violations"]))) == sorted(want)
        print(f"  {'ok ' if good else 'BAD'} mistake run {name}: {r['stars']} stars {r['violations']}")
        if not good: fail(name)

    print("\n=== PARALLEL WASHER (round 2: 4-1 to 4-3) ===")
    for lid in PARALLEL:
        lv = LEVELS[lid]
        r = winter_replay(lv, parallel_plan_events(lv))
        print(f"  {lid}: par plan with overlap at 0.7 s/action: {r['totalTimeMs']}ms (par {lv['parSeconds']}s), {r['stars']} stars, violations {r['violations']}")
        if r["stars"] != 3: fail(f"{lid} parallel par plan does not earn 3 stars")
        if r["loads"] != len(lv["loads"]): fail(f"{lid} parallel plan wash count")

    print("\n=== RNG self-check ===")
    # known-answer vectors, cross-checked against the JS reference when node is available
    print("  fnv1a32('a') =", fnv1a32("a"), "(expected 3826002220)")
    if fnv1a32("a") != 3826002220: fail("fnv1a32 known answer")
    r = mulberry32(1)
    print("  mulberry32(1) first u32 =", r())

    if "--export" in sys.argv: export()
    print("\nRESULT:", "ALL CHECKS PASSED" if ok else "FAILURES")
    sys.exit(0 if ok else 1)

# ---------------------------------------------------------------- export
def level_json(lv):
    """A levels.json entry. Winter levels add flags.dryer/rack and a drying plan per wash (GDD 12.10);
    Tutorial 1-4 entries are byte-identical to v0.3."""
    c = level_items(lv)
    evs, n, _, par = par_of(lv)
    winter = lv.get("winter")
    flags = {"showFillRing": lv["tutorial"] >= 2, "smallItemLoss": lv["small"]}
    if winter: flags.update(dryer=True, rack=winter["rack"])
    if lv.get("parallel"): flags["parallel"] = True
    sol = []
    for k, ld in enumerate(lv["loads"]):
        s = {"items": ld["items"], "bags": ld["bags"]}
        if winter:
            w = winter["washes"][k]
            s["dryer"] = {"items": w["dryer"]["items"], "bags": w["dryer"]["bags"]} if w["dryer"] else None
            s["rack"] = w["rack"]
        sol.append(s)
    return {"id": lv["id"], "tutorial": lv["tutorial"], "seed": lv["seed"],
            "bags": 2 if (lv["small"] or any(ld["bags"] for ld in lv["loads"])) else 0,
            "bagsReusable": True, "flags": flags, "tutorialCard": lv["card"],
            "items": [{"id": k, "count": v} for k, v in c.items()],
            "par": {"seconds": par, "multiplierTenths": lv["m10"], "minLoads": len(evs), "solution": sol}}

def export():
    d = os.path.dirname(os.path.abspath(__file__))
    items = []
    for i in ITEMS:
        x = it(i)
        items.append({"id": i, "name": x["name"], "weight": x["W"], "bulk": x["B"], "swell": x["swell"], "tier": x["tier"],
                      "bleeds": x["bleeds"], "hygiene": x["hygiene"], "small": x["small"], "shedder": x["shedder"],
                      "tumble": x["tumble"], "handWash": x["handWash"], "wrinkles": x["wrinkles"], "dryTime": x["dryTime"],
                      "dryerOnly": x["dryerOnly"]})
    json.dump({"schema": 1, "items": items}, open(os.path.join(d, "items.json"), "w"), indent=2)

    lvs = [level_json(lv) for lv in LEVELS.values()]
    json.dump({"schema": 1, "levels": lvs}, open(os.path.join(d, "levels.json"), "w"), indent=2)

    def pack(e): return {"weight": e["W"], "dryBulk": e["B"], "wetBulkTenths": e["wetT"], "zone": e["zone"], "jam": e["jam"],
                         "costMs": e["costMs"], "violations": sorted([list(v) for v in e["viol"]]), "illegal": e["illegal"]}
    fx = {"schema": 1,
          "notes": "Load format: {items:[ids], bags:[[ids]]}. Ids are def ids (instance ids 'def#n' also accepted). "
                   "Violations are [rule, severity] pairs, sorted. wetBulkTenths is an integer (wet bulk x 10).",
          "traps": [{"name": n, "load": ld, "expect": pack(evaluate(ld))} for n, ld, _, _ in TRAPS],
          "illegal": [{"name": n, "load": ld, "expect": evaluate(ld)["illegal"]} for n, ld, _ in ILLEGAL_TESTS],
          "zones": [{"weight": W, "dryBulk": B, "zone": z} for W, B, z in ZONE_CASES],
          "jam": [{"weight": W, "wetBulkTenths": wt, "jam": j} for W, wt, j in JAM_CASES],
          "cycleCosts": [{"weight": W, "dryBulk": B, "costMs": cycle_ms(W, B)} for W, B in COST_CASES],
          "stars": [{"violations": [list(x) for x in v], "jam": j, "totalMs": t, "parSeconds": p,
                    "loads": n, "minLoads": mn, "stars": st}
                    for v, j, t, p, n, mn, st in STAR_CASES],
          "rng": {
              "fnv1a32": [{"input": s, "hash": fnv1a32(s)} for s in ["", "a", "14010:0:sock_white#1", "12030:hamper"]],
              "mulberry32": [{"seed": s, "u32": (lambda g: [g() for _ in range(4)])(mulberry32(s))} for s in [0, 1, 123456789]],
              "lostThresholdU32": LOST_THRESHOLD,
          },
          "par": [{"levelId": lid, "itemCount": n, "multiplierTenths": lv["m10"], "sumCostMs": c, "parSeconds": p}
                  for lid, lv in LEVELS.items() if "winter" not in lv for _, n, c, p in [par_of(lv)]],
          "noReuseAlternative43": [{"items": x["items"], "bags": x["bags"]} for x in NO_REUSE_43],
          "hamperShuffle": [{"levelId": lid, "levelSeed": lv["seed"], "instanceIdsIn": instance_ids(lv),
                             "instanceIdsOut": shuffle_ids(instance_ids(lv), lv["seed"])}
                            for lid, lv in LEVELS.items() if lid in ("1-1", "4-1")]}
    # consequence scenarios (load_index is 0-based)
    scen = [
      ("loose small items, lost or stretched by seeded dice", 14010, 0,
       L(["tee_white#1", "sock_white#1", "undies_white#1"])),
      ("loose small items, mix of lost and stretched (second wash of the level)", 14030, 3,
       L(["sock_black#1", "undies_black#1", "sock_worn_navy#1"])),
      ("bleed turns lights pink, bleeder itself unchanged", 11020, 1, L(["tee_red#1", "tee_white#1", "shirt_white#1"])),
      ("dirty load: stained beats lint on a clean dark item; flex dark gets lint", 13030, 2,
       L(["rag_white#1", "rag_grey#1", "tee_black#1", "jeans_blue#1"])),
      ("white rag in the lights: smudged and ruined", 13020, 0, L(["rag_white#1", "tee_white#1", "towel_white#1"])),
      ("jam balloons everything in the drum", 12030, 0, L(["puffer_navy#1", "hoodie_navy#1", "hoodie_navy#2", "trousers_black#1"])),
    ]
    fx["consequences"] = [{"name": n, "levelSeed": s, "loadIndex": li, "load": ld,
                           "expect": consequences(ld, s, li)} for n, s, li, ld in scen]

    # ---- winter groups (v0.4). Everything above is unchanged from v0.3.
    fx["washerWinter"] = [{"name": n, "load": ld, "expect": pack(evaluate(ld))} for n, ld, _, _ in WINTER_WASH_TRAPS]
    def dpack(x): return {"wetBulkTenths": x["wetT"], "zone": x["zone"], "slowest": x["slowest"], "costMs": x["costMs"],
                          "damp": x["damp"], "violations": sorted([list(v) for v in x["viol"]]), "illegal": x["illegal"]}
    fx["dryerRuns"] = [{"name": n, "run": ld, "expect": dpack(dryer_eval(ld))} for n, ld, _, _ in DRYER_CASES]
    fx["dryerCosts"] = [{"wetBulkTenths": wt, "slowest": s, "costMs": dryer_cost_ms(wt, s)} for wt, s in DRYER_COST_CASES]
    fx["dryerZones"] = [{"wetBulkTenths": wt, "zone": z} for wt, z in DRYER_ZONE_CASES]
    fx["rackSpots"] = [{"item": i, "spots": rack_spots(i)} for i, _ in RACK_SPOT_CASES]
    fx["winterPar"] = [{"levelId": lid, "itemCount": n, "multiplierTenths": LEVELS[lid]["m10"], "makespanMs": s["makespanMs"],
                        "peakSpots": s["peakSpots"], "peakClips": s["peakClips"], "parSeconds": p}
                       for lid in WINTER for _, n, _, p in [par_of(LEVELS[lid])] for s in [winter_schedule(LEVELS[lid])]]
    runs = [{"name": f"{lid} par plan played at 0.7 s per action", "levelId": lid, "events": plan_events(LEVELS[lid])}
            for lid in WINTER]
    for name, lid, rack, shake, _ in WINTER_MISTAKES:
        m = with_rack(LEVELS[lid], rack, shake)
        runs.append({"name": name, "levelId": lid, "events": plan_events(m)})
    runs += [{"name": f"{lid} parallel washer: par plan with overlap at 0.7 s per action", "levelId": lid,
              "events": parallel_plan_events(LEVELS[lid])} for lid in PARALLEL]
    for r in runs: r["expect"] = winter_replay(LEVELS[r["levelId"]], r["events"])
    runs.append({"name": "packed dryer run comes out damp, then dries again", "level": level_json(PACKED_LEVEL),
                 "events": packed_events(), "expect": winter_replay(PACKED_LEVEL, packed_events())})
    fx["winterRuns"] = runs
    json.dump(fx, open(os.path.join(d, "fixtures.json"), "w"), indent=2)
    print("exported items.json, levels.json, fixtures.json")

if __name__ == "__main__":
    main()
