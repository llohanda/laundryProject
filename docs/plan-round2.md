# Round 2: skip on the Start button (level 10+), tighter dryer, permanent rack, beanie, cheatsheet

## Context
Playtest of the M15 winter UI plus the round-1 fixes. This round changes game rules, not just UI: it touches the engine, `tools/verify_gdd.py` (the reference model), fixtures, par and GDD. Order of work follows CLAUDE.md: verify_gdd.py first, then the TS engine to match, then UI. Content numbers (`levels.json`, `items.json`, `fixtures.json`) come only from `verify_gdd.py --export`, never by hand. `config.json` is hand-maintained and mirrored in verify_gdd.py constants (:240-244).

Decisions already made by the user: parallel washer from 4-1 (level 10); dryer drum 160 (good <= 533, heavy <= 1067); rack items stay until the level ends and small items stay free of spot cost; puffer and jackets are dryer-only, and the puffer is made lighter (dry bulk 26) so it can be a "good" dryer run.

## Steps (each ends with `npm test` + `python3 tools/verify_gdd.py`)

### 1. Quick UI-only changes
- **Cheatsheet colour** (`src/ui/styles.css` `.cheatsheet`, `Cheatsheet.tsx`): put it on a solid light card (`--paper` background, dark text, bold section headers; severity colours darkened for contrast: major `#b3261e`, minor `#8a5a00`, ok `#1b6e3c`). Currently light-grey text on the dark result page.
- **Remove the Finish button and any finishing indicator for winter** (user: "remove the finishing indicator altogether"): delete the Finish block in `WinterLevel.tsx` (~514-521), `.finish` / `.finish.auto` / `@keyframes autofill` CSS, strings `level.finish`/`finishWait`, and the `AUTO_FINISH_MS` import in the UI. Nothing is shown; the level just ends. Keep `finish()` and the auto path in `winterStore.tick()` (replay, Solve depend on them); `autoFinishAt` stays internal. Set the auto delay to 0 when no wait remains (otherwise the 1.5 s is billed to the game clock). Update winterStore tests.
- **Remove the peg-hanger circle** (`RackUnit`: `.peg-hanger` svg/CSS). Small items are drawn small along the rack bar (clip, no spot). Keep the `rackPegClips` limit.
- **Beanie / small-item "lost" has no visual** (cause found): `ItemSprite.tsx:164-169` hides a lost item only for `sock` and `undies`; a lost beanie or tights is drawn like a normal item, and the seeded dice give "lost" for the beanie when washed first (5-2 wash index 0 or 3), so there is no mark. Fix: draw lost as an empty peg for every `small` kind (and note in GDD 11 / 13.6 that lost applies to all small items). No engine change.

### 2. Rack: items stay until the level ends (engine + Python + UI)
- `rackUse` (`winter.ts:82-91`) and `canHang` stop freeing spots when `dryAt` passes; `winterSchedule` (`dryer.ts:81-108`) and verify_gdd.py (`rack_peaks` 286-292, `winter_schedule` 294-312, the `live` filter in `winter_replay` ~368) drop the `until`. `dryAt` is kept for `lastFinish`.
- No par plan breaks: total rack use per level is at most 5 spots / 1 clip (5-2: 3/1, 5-3: 3/0, 6-1: 2/0, 6-2: 4/1, 6-3: 5/1). `peakSpots` fixture for 6-3 changes 4 -> 5.
- UI `RackUnit`: drop the `dryAt > now` filter so dry items stay hanging (dry bar full, sprite not wet); basket shows only dryer output (`where==='done'`). Update `.dry-bar`, `.dry-basket`, GDD 6.6 (333, 354), 9.6, 9.7.

### 3. Dryer drum 160 + dryer-only items
- `config.json`: `dryerWetBulkTenths` 1600, `dryerGoodTenths` 533, `dryerHeavyTenths` 1067; mirror in verify_gdd.py (240-244, `DRYER_COST_CASES`/`DRYER_ZONE_CASES` 810-814, asserts at 953/969). `dryer.ts` and the `DryerRing` UI read config, so they follow.
- **Dryer-only items** (user decision): new item field `dryerOnly: true` on `puffer_navy`, `jacket_navy`, `jacket_white` (added in verify_gdd.py's item table, exported to `items.json`, `schema.ts` ItemDef, optional/default false). The rack refuses them (`WinterSim.canHang` / `place 'rack'`, and `winter_replay`), the move shakes like a full rack. Rulebook line + sprite hint are out of scope unless asked.
- **Keep the puffer 'good' by sizing** (user decision): a puffer alone is 800 tenths, over the new 533. Lower `puffer_navy` dry bulk from 40 to 26 (wet = 26 x 2.0 = 520 <= 533) in the item table. **Consequence the user accepted:** the puffer appears in 2-3, 3-3, 4-3 and 6-3, so Tutorial 2-3 and later numbers change (2-3's "puffer + hoodie x2 + trousers" jam only just survives at wet 100.4; 4-3's "puffer in the dirty load jams (wet 104)" trap becomes 76 and stops jamming), and the GDD promise that Tutorials 1-4 stay unchanged (Overview, 12.10, A.3) is dropped. verify_gdd.py re-derives par/minLoads/traps for those levels and re-exports; any level whose designed trap vanishes gets re-checked and reported before commit. (Cheaper alternative if this proves too disruptive: a winter-only item variant for the puffer; say the word.)
- Par plans with a "good" dryer run now over 533: **5-1** (580, 576), **6-2 wash 2** (542), **6-3** (puffer + jacket_navy together = 700 > 533 so they need separate dryer runs). Fix through the generator in verify_gdd.py (it already searches plans and checks minimal washes), then re-export:
  - 6-2: move `tee_white` to the rack (dryer run 492, par stays 187).
  - 6-3: puffer and both jackets all go to the dryer, split across runs so each stays <= 533; par is recomputed by the script (expected to rise).
  - 5-1 (no rack): re-split or re-pick the dryer contents so both runs are <= 533 (if that needs an extra wash the script computes the new par).
- Redesign `PACKED_LEVEL` / `packed_events` (each wash is now 808, both = 1616 = illegal) so the packed-and-damp fixture still exists.
- Regenerate `dryerRuns`, `dryerCosts`, `dryerZones`, `winterPar`, `winterRuns`. Update `content.test.ts:103-111`, GDD 6.6 table, 9.5, 12.8/12.9, 13.1, 21, A.3.

### 4. Parallel washer + skip on the Start button from level 10 (4-1 to 4-3)
- **Model**: reuse the winter machinery (`WinterSim`, `winter_replay`, `winterSchedule` already work with no dryer/rack). New optional level flag (e.g. `parallel: true`) in `schema.ts:68-70` for 4-1..4-3, because `content.test.ts:99-100` requires tutorial < 5 flags to be exactly `{showFillRing, smallItemLoss}` and GDD 12.10 says 1-4 stay stable; route `Level.tsx:40` as `dryer || parallel`.
- **Engine** (verify_gdd.py first): on `unload washer` in a no-dryer level, items go straight to `done` and bags return to the slot (like the dryer branch `winter.ts:228-234`); `place` to dryer/rack refused; honour `bagsReusable`; `canFinish` ok with an empty washer. Mirror in `winter_replay` (394-412, 437-444) and `plan_events` (484-552).
- **Par**: keep the existing allowance formula (`3*items+10`) for these levels via the flag (do not use `winterParSeconds` 4i+10); retune `m10` with `tools/par_report.py` since decision time now overlaps the wash. `par` fixtures for 4-1..4-3 move into `winterPar`/`winterRuns`.
- **UI**: 4-x uses `WinterPlay` with no dryer/rack (hide those widgets; flag-driven). `WasherUnit` shows both the running load and any newly placed drum items so bags can be filled while it runs. 1.5 s spin / wash overlay not used.
- **Skip on Start button** (levels 10+ and winter): while a machine runs, its Start button becomes the skip button (same spot, same size, shows seconds left, calls `actions.unload`); remove the corner `SkipButton` (`WinterLevel.tsx:92-102`, `.skip-timer`). Applies to the dryer's Start too.
- Auto-finish: end with `finish` waitMs 0 at the last washer unload in no-dryer levels.
- Update tests: `fixtures.test.ts`, `content.test.ts`, `levelStore.test.ts` (4-x cases move to the winter store), `engine.test.ts` GDD-15 example (keep classic `replay()` for old runs; replay entry picks by flag), `analytics.test.ts`, `debug.test.ts` filters.

## Critical files
`tools/verify_gdd.py`, `src/engine/winter.ts`, `src/engine/dryer.ts`, `src/engine/schema.ts`, `src/content/{config,levels,items,fixtures}.json` (generated), `src/ui/WinterLevel.tsx`, `src/ui/winterStore.ts`, `src/ui/Level.tsx`, `src/ui/Cheatsheet.tsx`, `src/art/ItemSprite.tsx`, `src/ui/styles.css`, `GDD.md` (add an Appendix A.3 entry; M-number per Section 20), plus the tests listed above.

## Verification
- `python3 tools/verify_gdd.py` (use `/usr/bin/env python3` in this shell), then `python3 tools/verify_gdd.py --export` and copy outputs into `src/content/`; `npm test`; `npx tsc --noEmit`; `npx vite build`.
- Manual (`npm run dev`, `http://localhost:5173/?debug=1#/levels`): on 4-1 fill a bag while the washer runs, skip on the Start spot; levels 13-18 have no Finish button but end by themselves; dryer ring tick at one third now trips with the same loads that used to be fine; rack items stay after drying; peg circle gone; beanie washed first now shows an empty peg; cheatsheet readable.

## Status
Nothing in this plan is implemented yet (commit fe601d8 only added round 1 and this plan as docs/plan-round2.md). The user's report "cannot parallel the washing machine in 10-12" is step 4, still to do. Update docs/plan-round2.md with this version when implementing.

## Risks to flag to the user
- This is several milestones of work (engine + reference model + content re-derivation). Suggest doing step 1 now and steps 2-4 as separate commits.
- The 5-1 and 6-3 par solutions are changed by the generator, so their par numbers change; levels 4-1..4-3 retune their par.
