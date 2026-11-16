# Query notes: reading the playtest data

How to answer the GDD §16.4 questions from the Supabase `runs` table. Every query here is read-only.

**Where to run them:** Supabase dashboard → **SQL Editor** → New query → paste → **Run**. The editor runs as the database owner, so no key is needed. Each result has a download button if you want it as a CSV.

**Before each query:** every query starts with the same two lines that pick which runs count:

```sql
with r as (select * from public.runs
           where game_version = '0.3.0')          -- the playtest build
```

- Change `'0.3.0'` if you bump the version for a new round of playtesting.
- To leave your own test runs out, add `and player_id <> 'your-player-id'`. Debug mode (`?debug=1`) shows your id in Settings.

**What's in a row:** `level_id`, `outcome` (`finished`, `jam` or `abandon`), `stars`, `time_ms`, `player_id`, `created_at`, and `payload`, which is the whole run record from GDD §15. `payload->'result'->'violations'` is a list of `[rule, severity]` pairs. `payload->'events'` is every decision the player made.

**Par tuning** uses a script instead of SQL, because it needs the par formula. Export the table as a CSV, then run `python3 tools/par_report.py runs.csv`. See [the par tuning section](#9-par-tuning).

---

## 1. Who played, and how much

```sql
with r as (select * from public.runs where game_version = '0.3.0')
select count(*)                  as runs,
       count(distinct player_id) as players,
       min(created_at)           as first_run,
       max(created_at)           as last_run
from r;
```

All builds side by side:

```sql
select game_version, count(*) as runs, count(distinct player_id) as players
from public.runs group by game_version order by game_version;
```

## 2. How far players get

The furthest level each player has passed (1 star or better), counted per level. `null` means the player hasn't passed any level yet.

```sql
with r as (select * from public.runs where game_version = '0.3.0')
select furthest_passed, count(*) as players
from (select player_id, max(level_id) filter (where stars >= 1) as furthest_passed
      from r group by player_id) p
group by furthest_passed
order by furthest_passed nulls first;
```

## 3. Fail rate and outcomes per level

- `fail_pct` is the share of played runs (finished or jammed) that got 0 stars.
- `quit_pct` is the share of all runs that were abandoned.

```sql
with r as (select * from public.runs where game_version = '0.3.0')
select level_id,
       count(*)                                        as runs,
       count(distinct player_id)                       as players,
       count(*) filter (where outcome = 'finished')    as finished,
       count(*) filter (where outcome = 'jam')         as jams,
       count(*) filter (where outcome = 'abandon')     as quits,
       round(100.0 * count(*) filter (where outcome <> 'abandon' and stars = 0)
             / nullif(count(*) filter (where outcome <> 'abandon'), 0), 1) as fail_pct,
       round(100.0 * count(*) filter (where stars = 3)
             / nullif(count(*) filter (where outcome <> 'abandon'), 0), 1) as three_star_pct,
       round(100.0 * count(*) filter (where outcome = 'abandon') / count(*), 1) as quit_pct
from r
group by level_id
order by level_id;
```

## 4. Most common mistakes per level

`runs_with_it` counts runs. `times` counts every occurrence, because one run can make the same mistake in two loads.

```sql
with r as (select * from public.runs where game_version = '0.3.0')
select level_id,
       v->>0               as rule,
       v->>1               as severity,
       count(distinct id)  as runs_with_it,
       count(*)            as times
from r, jsonb_array_elements(r.payload->'result'->'violations') as v
group by level_id, rule, severity
order by level_id, runs_with_it desc;
```

What the rules mean: `COLOR_BLEED` is a bright colour running onto other clothes, `COLOR_DYE` is light and dark washed together, `COLOR_LINT` is a white rag shedding on dark items, `HYG_DIRTY_WITH_LIGHT` / `HYG_DIRTY_WITH_DARK` are rags or dirty items with clean clothes, and `SMALL_LOOSE` is a small item not in a bag. Jams aren't a rule: they show up as `outcome = 'jam'` (see section 3).

## 5. Time spread per level

Times are in seconds, for runs that finished with no mistakes. These are the runs par is meant for. The `par_s` column is the current par, copied from `levels.json`, for comparison.

```sql
with r as (select * from public.runs where game_version = '0.3.0'),
par(level_id, par_s, min_loads) as (values
  ('1-1', 59, 2), ('1-2', 70, 2), ('1-3', 85, 2), ('2-1', 104, 2), ('2-2', 116, 3), ('2-3', 126, 3),
  ('3-1', 81, 2), ('3-2', 95, 3), ('3-3', 127, 4), ('4-1', 85, 2), ('4-2', 123, 3), ('4-3', 140, 4))
select r.level_id,
       count(*)    as clean_runs,
       par.par_s,
       round((percentile_cont(0.10) within group (order by time_ms) / 1000)::numeric, 1) as p10_s,
       round((percentile_cont(0.33) within group (order by time_ms) / 1000)::numeric, 1) as p33_s,
       round((percentile_cont(0.50) within group (order by time_ms) / 1000)::numeric, 1) as median_s,
       round((percentile_cont(0.90) within group (order by time_ms) / 1000)::numeric, 1) as p90_s,
       round(100.0 * count(*) filter (where time_ms <= par.par_s * 1000) / count(*), 1) as under_par_pct
from r join par using (level_id)
where r.outcome = 'finished'
  and jsonb_array_length(r.payload->'result'->'violations') = 0
  and (r.payload->'result'->>'loads')::int <= par.min_loads
group by r.level_id, par.par_s
order by r.level_id;
```

If par changes, update the `values` list. `python3 tools/par_report.py` reads the current values automatically.

## 6. Rulebook use per level

How often players open the rulebook (book icon) in each level. Many opens on a level suggests the tutorial card didn't land.

```sql
with r as (select * from public.runs where game_version = '0.3.0'),
opens as (
  select id, level_id,
         (select count(*) from jsonb_array_elements(r.payload->'events') e
          where e->>'type' = 'rulebook' and (e->>'open')::boolean) as n
  from r)
select level_id,
       count(*)                           as runs,
       count(*) filter (where n > 0)      as runs_with_rulebook,
       round(100.0 * count(*) filter (where n > 0) / count(*), 1) as pct,
       round(avg(n), 2)                   as avg_opens
from opens
group by level_id
order by level_id;
```

## 7. Where players quit

For abandoned runs: how far into the level they got, and whether they came back and passed it later.

```sql
with r as (select * from public.runs where game_version = '0.3.0')
select a.level_id,
       count(*)                                                       as quits,
       count(distinct a.player_id)                                    as players,
       count(*) filter (where (a.payload->'result'->>'loads')::int = 0) as before_first_wash,
       round(avg((a.payload->'result'->>'loads')::int), 2)            as avg_loads_washed,
       round(avg(a.time_ms) / 1000.0, 1)                              as avg_seconds_in,
       count(distinct a.player_id) filter (where later.passed)        as came_back_and_passed
from r a
cross join lateral (
  select exists (select 1 from r f
                 where f.player_id = a.player_id and f.level_id = a.level_id
                   and f.stars >= 1 and f.created_at > a.created_at) as passed) later
where a.outcome = 'abandon'
group by a.level_id
order by a.level_id;
```

A "quit" includes **Restart** from the quick-settings menu, since that abandons the run and starts a fresh one. A high count with a high `came_back_and_passed` is normal retrying. A high count where players never pass is a wall.

## 8. Are the hidden rules being discovered?

The game never teaches three things: **flex items** (jeans, trousers, jackets and worn socks can go in any load), **lint** (a white rag sheds on dark items) and **puffer swelling** (the puffer jacket balloons when wet). Discovery shows up as the mistake getting rarer from one attempt to the next.

**Lint and the other mistakes, by attempt number.** Attempt 1 is each player's first run of that level.

```sql
with r as (select * from public.runs where game_version = '0.3.0'),
tries as (
  select r.*, row_number() over (partition by player_id, level_id order by created_at) as attempt
  from r where outcome <> 'abandon')
select level_id,
       least(attempt, 4)                         as attempt,      -- 4 means "4th or later"
       count(*)                                  as runs,
       round(100.0 * count(*) filter (where payload->'result'->'violations' @> '[["COLOR_LINT"]]') / count(*), 1) as lint_pct,
       round(100.0 * count(*) filter (where outcome = 'jam') / count(*), 1) as jam_pct,
       round(100.0 * count(*) filter (where stars = 0) / count(*), 1)       as fail_pct
from tries
where level_id >= '2-3'
group by level_id, least(attempt, 4)
order by level_id, attempt;
```

- **Lint** can only happen where there's a white rag: 3-2, 3-3, 4-2 and 4-3. `lint_pct` falling across attempts means players found it.
- **Puffer:** the puffer is in **2-3** (where it's introduced), **3-3** and **4-3**. Most jams on those levels involve it. `jam_pct` falling from attempt 1 to 2 means it was learned. If 3-3 and 4-3 still show high first-attempt jams, the lesson from 2-3 didn't stick.

**Flex items** don't produce a mistake when they're missed. Instead, players wash them in an extra load. A clean run (no mistakes) that used more loads than the minimum is the sign:

```sql
with r as (select * from public.runs where game_version = '0.3.0'),
min_loads(level_id, n) as (values
  ('1-1', 2), ('1-2', 2), ('1-3', 2), ('2-1', 2), ('2-2', 3), ('2-3', 3),
  ('3-1', 2), ('3-2', 3), ('3-3', 4), ('4-1', 2), ('4-2', 3), ('4-3', 4))
select level_id,
       count(*)                                                                as clean_runs,
       count(*) filter (where (payload->'result'->>'loads')::int > min_loads.n) as extra_load_runs,
       round(100.0 * count(*) filter (where (payload->'result'->>'loads')::int > min_loads.n)
             / count(*), 1)                                                    as extra_load_pct
from r join min_loads using (level_id)
where outcome = 'finished' and jsonb_array_length(payload->'result'->'violations') = 0
group by level_id
order by level_id;
```

High `extra_load_pct` on Tutorial 3 and 4 levels (3-x, 4-x) usually means players haven't realised jeans and jackets can go with the rags, or that worn socks can go with the darks.

**To see exactly what one player did:** copy a run's `payload` and step through `events`. Each `place` names the item and where it went, and each `start` is a wash.

```sql
select created_at, outcome, stars, time_ms, payload->'events' as events
from public.runs
where player_id = 'their-player-id' and level_id = '2-3'
order by created_at;
```

## 9. Par tuning

1. Export the data: Table Editor → `runs` → **Export → CSV**. Save it anywhere, for example `~/Downloads/runs.csv`.
2. Run:
   ```
   python3 tools/par_report.py ~/Downloads/runs.csv
   ```
   - `--exclude-player <id>` leaves your own runs out. It's repeatable.
   - `--version all` includes every build.
   - `--share 0.5` sets par at the median player instead of the fastest third.
3. The report prints one row per level, followed by suggested changes such as `level("1-1", ...): 16 -> 14 (par 59s -> 53s)`. Levels with fewer than 5 players who completed a clean run are marked `*` and never get a suggestion.
4. To apply a suggestion:
   - Change that number (the 4th argument of `level(...)` in `tools/verify_gdd.py`).
   - Run `python3 tools/verify_gdd.py --export`.
   - Move the three regenerated files (`tools/items.json`, `levels.json`, `fixtures.json`) into `src/content/`.
   - Run `npm test`.
   - Never edit the numbers in `levels.json` by hand.
5. Update the par values in sections 5 and 8 of this file to match.

**How the suggestion works:** par only matters for a run with no mistakes and the minimum number of loads. Such a run gets 3 stars if it beats par and 2 if it doesn't. The script takes each player's fastest such run and puts par where the fastest third of players make it.
