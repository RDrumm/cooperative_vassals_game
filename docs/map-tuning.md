# Map tuning log

What the maps should feel like, what they are now, and what was tried. Update it in every tuning round.

## Drawing maps

In the project folder, in PowerShell or Git Bash:

```powershell
node server/scripts/map-workbench.ts
```

That draws seeds 1 to 3 for 4 and 8 players, the two sizes of game, one page per size. A small window opens and closes by itself.
The pages land in `build/map-workbench/<date>_<time>/`, for example `8-players.png`. They are never committed.

| Wanted | Add to the command |
| --- | --- |
| One size of game, or other maps | `--players 8 --seeds 1-6` |
| Compare settings side by side | `--variant default --variant map_outer_width_hexes=12` |
| Several settings in one variant | `--variant map_outer_width_hexes=12,map_towns_per_domain=3` |
| Save a variant under a name | `--players 8 --variant map_outer_width_hexes=12 --save wide` |
| Draw a saved set again, at the size it was saved for | `--variant wide` |
| A saved set with one more change | `--variant wide,map_towns_per_domain=3` |
| See the saved sets | `--list` |
| Bigger maps, with names | `--map-size 1800` |

* The maps come from the real generator and are drawn by the game's own map code, zoomed all the way out, without fog.
* The figures are the starting units, in their player's colour.
* Settings the generator cannot build are shown in red on the page, and the other maps are still drawn.
* `--save` saves only when the whole command is right and every map asked for can be drawn.
* Saved sets live in `docs/map-settings/` and are committed. Each holds every `map_*` setting, for one
  size of game (`--list` shows which).
  They do not hold generator code: after a code change, the same set can give a different map.

A change to the generator's code is expected to move the digests pinned in `server/test/map-output.test.ts`: bump
`MAP_GENERATOR_VERSION` and record the new ones. Changing a default setting does not move them.

## What the designer is aiming for

The designer's comments of 2026-12-18, after checking the map on the phone, word for word:

> * Starting hold is too far from the center. In my mind, the starting hold/towns should be just outside the safe area,
>   and over time the player will expand their control to additional towns located closer to the maps edge/farther into
>   the rough terrain of the map
> * I envision there being more than just the 2 starting towns. They should spawn farther out, in the rough outer ring.
>   Let's say an additional 2 per player for now.
> * The safe area could be more visually interesting. Functionally I don't want it to change, but I like the idea of it
>   for instance having a visual wall that wraps the area and makes it look "safe", and for it to be filled with
>   town-like buildings that make it look very urban
> * Rough terrain should be generated in ways that more closely mimic what a real map may look like. By that I mean
>   things like the forests should generate in large connected clumps of just forest, like a large forest might in real
>   life. Water should form into either rivers or lakes, with rivers running in long lines (of varying widths, say 1-3
>   tiles? and lakes being like the forest clumps but maybe smaller. Mountains and hills should run in ranges, which I
>   imagine being somewhere between the forest clumps and rivers. They group together like rivers, but do no run nearly
>   as long. This will be the hardest to tune I imagine, I understand my instructions aren't entirely clear here.

Terrain shapes were built in #346 and outer towns in #345.

Further decisions of 2026-12-18 (#346), word for word:

> * I don't want to tie hills to mountains. I think it's perfectly normal for hills to exist independently. I will say
>   having Hills be more likely to appear adjacent to mountains is perfectly acceptable.
> * Water pile-up is acceptable, I'm interested to see what that might look like
> * Shares being uneven is perfectly acceptable, players are not expected to have perfectly symmetrical slices of the map
>   available and may even have access to different resources based on terrain at later points so as to deliberately
>   increase the asymmetrical nature.

## Current settings

The defaults are in `server/src/world/ruleset.ts`. Each size of game has its own layout,
kept by the designer on 2026-12-18 (round 1, #350). Round 2 (#356) set the river width. Round 3 (#358) made
the terrain settings scale with the map. Round 4 (#364) filled the outer ring
and made the capital take up the same share of both maps. Round 6 (#605) widened the outer ring. Saved as `small-4-players` and `small-8-players`.

| Setting | 4 players | 8 players |
| --- | --- | --- |
| `map_hold_spacing_hexes` | 9 | 6 |
| `map_capital_radius_hexes` | 2 | 3 |
| `map_outer_width_hexes` | 11 | 16 |
| `map_river_width` | 2 | 3 |

The same for both sizes (placeholders, but for the towns and starting units):

| Setting | Value |
| --- | --- |
| `map_towns_per_domain` | 2 |
| `map_outer_towns_per_domain` | 2 |
| `map_outer_town_min_steps`, `map_outer_town_max_steps` | 6 (placeholder), 12 (designer, 2026-12-27, #474, then 60 minutes) |
| `map_town_distance_hexes` | 3 |
| `map_outward_pull` | 3 |
| `map_forest_percent`, `map_forest_min_hexes`, `map_forest_max_hexes` | 35, 15, 25 |
| `map_mountain_percent`, `map_range_min_length`, `map_range_max_length` | 7, 6, 8 |
| `map_range_hill_percent` | 55 |
| `map_hill_group_percent`, `map_hill_group_min_hexes`, `map_hill_group_max_hexes` | 12, 6, 10 |
| `map_lake_percent`, `map_lake_min_hexes`, `map_lake_max_hexes` (as in round 3) | 5, 6, 10 |
| `map_rivers_per_1000_edge_hexes` | 26 |
| `map_river_min_length_percent`, `map_river_max_length_percent` | 56, 94 |
| `map_bridge_max_hexes`, `map_bridge_detour_hexes` | 3, 2 |
| `map_fair_market_percent`, `map_fair_town_percent`, `map_fair_outer_percent`, `map_fair_edge_percent` | 35, 35, 50, 80 |
| `map_candidates` | 30 (placeholder) |
| `map_candidates_max` | 300 |
| `map_farm_room` | 1 |
| `map_stone_deposits`, `map_ore_deposits`, `map_gold_deposits` | 10, 8, 3 with 4 players; 18, 14, 5 with 8 (placeholders) |
| `map_deposit_min_percent` | 85 (placeholder) |
| `map_timber_spots`, `map_start_timber_spots` | 4 (placeholder), 2 |
| `map_fish_spots`, `map_start_fish_spots` | 4, 2 (placeholders) |
| `map_worth_deposit`, `map_worth_timber`, `map_worth_fish`, `map_worth_farm` | 100, 25, 25, 5 (placeholders) |
| `map_fair_worth_percent` | 25 |
| `build_range_hexes` | 3 |
| `map_starting_scouts` | 1 |
| `map_starting_soldiers` | 1 |

`build_range_hexes` is a game rule (how far a player may build), not a workbench setting. It is listed because the map
rules and the deposits use it.

A `map_outer_width_hexes` below 4 often has no room for the outer towns, so maps are refused unless
`map_outer_towns_per_domain` is 0.

With 8 players, 5 or 6 starting towns per player (`map_towns_per_domain`) can no longer make a game: they do not fit
with 2 spaces between towns (#445). The allowed range is still 0 to 6; narrowing it is deferred (#512).

No town is on a main road (#446), which leaves less room again. With 8 players and 4 starting towns per player, 8 of 20
games could be made, after about 233 candidates each (all 20 before, after about 36). With the default 2, and with 3,
every game tried was made (measured 2026-12-27).

Since #394 a game's map is the best of `map_candidates` maps that meet the rules under "Fair maps" in
`docs/architecture.md`, with towns chosen for even trips. The workbench draws those, with the marked spaces: deposits of
stone, ore and gold (#395), timber and fish (#525). A page takes a little over a second for each 8-player map.
The designer accepted how deposits look on 2026-12-28.

To tune what players can collect, change the `map_worth_*` settings (what each kind counts for), `map_fair_worth_percent`
(how even it must be) and the amounts. The designer expects to do so once more of the economy exists (round 5).

The two `map_outer_town_*_steps` settings are the knobs for how far out the outer towns lie: a unit's fastest trip from
the hold to each on the new map, counted in steps along a road over open ground, 5 minutes each today. With the defaults every seed from 1 to 100 gives a map at both sizes,
and the median trip is 50 minutes at both (measured 2026-12-27, over 100 seeds; 60 with 4 players and 70 with 8 while
the longest trip was 90). Every two towns are at least 3 steps apart (#445, a rule, not a
setting).
Narrow limits can leave no place, and the map is then refused.

What that gives, averaged over 100 maps (the fastest way, with today's unit speed; hexes in a straight line):

| | 4 players | 8 players |
| --- | --- | --- |
| Hold to market | 6 hexes, 30 minutes | 8 hexes, 40 minutes |
| Hold to the next hold | 9 hexes, 55 minutes | 6 hexes, 52 minutes |
| Hold to the map edge | 11 hexes, 87 minutes | 16 hexes, 123 minutes |
| Hexes beyond the holds, per player | 198 | 198 |
| Capital, share of the map | 19 hexes, 2.1% | 37 hexes, 2.1% |

## Terrain shapes, first version (#346)

* Short rivers and ranges happen: a line stops where it first leaves the map or meets the safe area. The designer keeps
  them as natural variety (2026-12-18).
* Rough and impassable ground is more common farther out on average only, and rivers may run in as far as the safe
  area's edge ("Average is enough", 2026-12-18).

## Round 1 (kept 2026-12-18, #350)

Aim: holds and starting towns just outside the safe area.

* The old formulas could not do it. The hold ring grew much faster with the player count than the safe area, so holds
  were 5, 10 and 16 hexes outside it at 4, 8 and 12 players. Settings that suited 12 players could not be built for
  fewer: the safe area swallowed the holds.
* The designer: one tuning variable for every player count "is probably folly". Games have exactly 4 or 8 players, each
  tuned on its own. 12 players would be exceptionally hard to balance and is a stretch goal (SG-05).
* Holds sit 4 hexes outside the safe area, the smallest gap that fits starting towns 3 hexes from their hold.
* Of three layouts for each size, Small "feels the most correct for both for now". A deeper outer ring was then chosen,
  to leave room to expand past the starting towns.
* Every one of 500 seeds built a map at both sizes.

For a later round: the walled, urban look of the safe area. At 4 players the safe area is only the market and the six
hexes around it.

## Round 2 (kept 2026-12-19, #356)

Aim, in the designer's words of 2026-12-19:

> * I'd also like a road to run the outer spaces of the safe zone now.
> * I feel like the rivers may be a little chunky. They often are 3 wide, which I did say was acceptable, but I think they
>   look better when they're 1 or 2 wide mostly.
> * Mostly 1 or 2 is preferable, 3 doesn't look terrible it's just when the whole river stays wide it take up a lot of space

Road speed stays as it is (`road_time_percent` 50), to see first what the ring road does for routes.

Try 1, shown 2026-12-19:

* A ring road along the outermost hexes of the safe area: 6 hexes with 4 players, 24 with 8.
* A river starts 1 or 2 wide and is 3 wide for at most 2 steps in a row. Three steps were tried first and differed
  little, so the shorter one was shown. Courses, towns and other roads of a seed are unchanged.

Fastest trips between neighbouring holds (seeds 1 to 25), and river hexes (seeds 1 to 300):

| | 4 players, before | after | 8 players, before | after |
| --- | --- | --- | --- | --- |
| Trips entirely by road | 39% | 70% | 2% | 16% |
| Steps on a road | 88% | 95% | 50% | 63% |
| Average trip, minutes | 51.5 | 49.4 | 54.1 | 52.4 |
| River hexes per map | 54 | 48 | 107 | 93 |
| River hexes in a stretch 3 or more wide (rivers alone on the map) | 19% | 5% | 21% | 7% |

Try 2, shown 2026-12-19. The designer on try 1: some rivers are wider than 3, "I suspect it's because
it's actually two different rivers running into each other". They were right: a single river almost never is.

* A river that reaches another one flows into it and ends there, instead of running on beside it or across it.
* Maps with a river spot more than 3 wide (300 seeds, rivers alone on the map; before this round, try 1, try 2):
  13%, 6%, 1% with 4 players and 34%, 20%, 4% with 8. What is left is a few hexes where two rivers meet.
* River hexes per map: 46 with 4 players, 87 with 8. Trips between holds are as in try 1.

The designer on try 2: "The ring road and the river merge fix look good." The widths were then shown again on their own, with
joining rivers in both cases. River hexes 1, 2 and 3 wide (300 seeds, rivers alone on the map):

| | 4 players | 8 players |
| --- | --- | --- |
| Old widths | 33%, 49%, 18% | 32%, 49%, 19% |
| New widths | 46%, 50%, 4% | 45%, 50%, 5% |

Try 3, shown 2026-12-19. The designer, on the width pictures: "the 2-3 thickness rivers look great on the
8 player map but less on the 4 player map, whereas the 1-2 widths look much more reasonable on the smaller 4 player map".
Rivers join in all of these (300 seeds):

| | River hexes per map | Share of the map | Maps with a spot 4 or more wide |
| --- | --- | --- | --- |
| 4 players, try 2 | 46 | 8.5% | 1% |
| 4 players, only 1 or 2 wide | 43 | 7.9% | 0% |
| 8 players, try 2 | 87 | 8.5% | 4% |
| 8 players, A: 1, 2 and 3 mixed (the old widths) | 100 | 9.7% | 16% |
| 8 players, B: always 2 or 3 | 117 | 11.4% | 22% |

Trips between holds do not change by more than a point or half a minute.

Kept: the ring road, joining rivers, only 1 or 2 wide with 4 players, and "A: 1-3 mixed" with 8. B was not chosen: rivers
would never narrow. While building it, a river was made to reach the one it joins (it could stop a hex short), which
changes a few hexes on about 1 map in 10 with 8 players and 1 in 75 with 4.

## Round 3 (kept 2026-12-19, #358)

Aim: terrain that scales with the size of the map, so that a larger map needs no new numbers; rivers through the capital;
short bridges.

Terrain settings (agreed before building; placing is as in round 2, and gave the same maps on 2,000 seeds at each size):

* A percentage for forests, mountains, hill groups and lakes: the share of the land outside the capital, before features
  overlap. The number of features follows from it and the size. Hills beside mountains come on top.
* A smallest and largest size, every size in between as likely. Sizes stay the same on a larger map "for now"; a
  double-width map was also shown with sizes that grow with the map's width, and as a share of its land. "Maybe there
  will be enough overlap that things will 'scale' naturally. If not that can be left to later tuning."
* Rivers scale in number and length: "I like rivers scaled much more, keep that."
* The pull towards the map edge is a setting, at round 2's strength. "Having more clear terrain in the middle ring and
  more rough terrain in the outer ring is an intentional design choice."
* The workbench shows open, rough and impassable ground on every map, in all and for each ring. How much is any type of
  rough or impassable "matters to me much more than the specific types".

An 8-player map twice as wide (`map_hold_spacing_hexes=12,map_capital_radius_hexes=8,map_outer_width_hexes=20`) keeps the
amounts: 56% open, 27% rough and 18% impassable, against 56%, 26% and 18%.

Rivers and roads, shown 2026-12-19:

* Rivers run through the capital and bend around the market, the one hex they must keep clear of.
* Bridges over rivers and lakes "should never be longer than 3 spaces long", and "long bridges should exist only when no
  shorter crossings are nearby": a road goes up to 2 hexes out of its way for each hex of water it saves. Where the ring
  road, which cannot bend, runs along a river for more than 3 hexes, some of that water becomes land.

* That last resort cuts a river on 3% of maps with 4 players and 16% with 8, all but one time in 450 on the ring road.
* Found in the review and fixed: a hex of water was worth a detour of 2.5 hexes instead of 2, so a road could go 5 hexes
  out of its way to save 2. On 2 of 2,000 maps with 8 players that led a market road through another player's hold. The fix
  changes 5 of 2,000 maps with 4 players and 25 with 8. On very wet maps a road could also step onto an island and back;
  a road now never visits a hex twice.
* The road from a hold to the map edge is drawn right up to the edge, instead of ending in the middle of the last hex.
* Rivers are 1 or 2 wide, and with 8 players also 3 wide for at most 2 steps in a row ("B looks best of those, the 1-2 w/ 3
  stretches"), after "those are some VERY fat rivers in the 8 player maps". Replaces "1-3 mixed" of round 2; only 1 or 2
  wide was shown too. River hexes in a spot 3 wide: 4%, against 17%.

Averages over 1,000 seeds, before and after:

| | 4 players | 8 players |
| --- | --- | --- |
| Maps with a bridge longer than 3 | 15%, 0% | 49%, 0% |
| Bridges 1 hex long | 58%, 84% | 52%, 80% |
| Maps with a river in the capital | 0%, 30% | 0%, 63% |
| Hold to market | 26.3, 26.7 minutes | 41.2, 42.5 minutes |
| Hold to the next hold | 49.6, 49.5 minutes | 52.1, 52.5 minutes |

Ideas for later: maps with a theme, "swampy" with much water or dry with many mountains; mostly small features with a few
huge ones; rougher ground nearer the holds (a pull of 1, "Gentler") if the map gets bigger.

## Round 4 (kept 2026-12-19, #364)

Aim: starting places no longer cut rivers, and lakes that look natural. Later also a fuller outer ring. The designer, 2026-12-19: holds and starting towns
"need to be on clear terrain, but NOT the starting roads"; many lakes "seem to just me stitchedo on to the sides of rivers".

Try 1, prototype, shown 2026-12-19. Maps where a river is split (500 seeds per size):

| | 4 players | 8 players |
| --- | --- | --- |
| Round 3 | 64% | 81% |
| Roads keep the terrain under them, also where starting units stand | 42% | 61% |
| The same, and towns take a dry hex when there is one | 19% | 27% |
| The same as the second row, and rivers bend around a hold's own hex | 32% | 51% |
| All three | 3% | 5% |

Lakes today: 39% of lakes touch a river with 4 players and 41% with 8; 70% and 91% of maps have one that does. Shown:
A, lakes apart from rivers (at least 2 hexes between); B, every lake on a river (at its inland end, or around its course);
C, one lake per river and the rest apart.

Try 2, prototype, shown 2026-12-19 beside C. The designer: "I like the one lake per river approach, but ONLY for rivers that
aren't already touching the edge of the map in two separate places"; one that ends within the map "flows into still water at
the end (the lake)". D: a river that stops inland ends in a lake; one that runs from edge to edge, or flows into another
river or its lake, gets none. Where no lake fits at the end (in the capital, beside a hold), the river runs on until one
does. The other lakes stand apart, so the number of lakes stays the same. Over 1,000 seeds per size:

| | 4 players | 8 players |
| --- | --- | --- |
| Rivers ending in a lake (made longer for it, of all rivers) | 68% (12%) | 54% (14%) |
| Rivers from edge to edge | 18% | 17% |
| Rivers flowing into another river or its lake | 14% | 29% |
| Lakes touching a river | 45% | 27% |
| Maps where a river is split | 4% | 7% |

Try 3, prototype, shown 2026-12-19. The designer on D: "something still feels off. Maybe lakes are too small?" D with larger
lakes. `map_lake_percent` counts lakes only; rivers come from their number and length. Shares of the land outside the
capital, 600 seeds per size:

| | 4 players: river, lake, lakes per map | 8 players: river, lake, lakes per map |
| --- | --- | --- |
| Lakes of 6 to 10 hexes, setting 5% (D) | 7.9%, 4.4%, 3 | 9.3%, 4.9%, 6 |
| Lakes of 12 to 18 hexes, setting 5% | 7.7%, 5.6%, 2 | 8.9%, 4.6%, 3 |
| Lakes of 18 to 28 hexes, setting 8% | 7.5%, 8.5%, 2 | 8.8%, 7.1%, 3 |

The designer on try 3: for standalone lakes "the biggest ones"; a lake at the end of a river "should scale in some way to the
width of the river. It's weird for a 1 width river to explode into an enormous lake".

Try 4, prototype, shown 2026-12-19. Standalone lakes of 18 to 28 hexes, counted on their own (the 5% setting gives 1 with 4
players, 2 with 8). An end lake gets its size from the river's average width over its last six steps. No lake touches a
hold. 600 seeds per size, no failures, rivers split on 6% and 7% of maps:

| Hexes per hex of river width | Average end lake, river 1 wide / about 2 wide (4 players; 8 players) | Lakes, share of the land outside the capital |
| --- | --- | --- |
| 5 to 7 | 6 / 12; 6 / 13 | 6.5%, 6.5% |
| 8 to 12 | 11 / 20; 10 / 22 | 7.9%, 7.5% |

The designer first kept D with the smaller end lakes and standalone lakes of 18 to 28 hexes, and dropped both ideas for
fewer cut rivers. It was built, then the round was opened again.

Try 5, shown 2026-12-19. The designer: "I feel like there's too much open terrain in the outer ring". Ground in the outer
ring, 400 maps per size, with the lakes of try 4:

| Forest, hill groups, mountains, pull | 4 players: open, rough, impassable | 8 players |
| --- | --- | --- |
| A: 23, 6, 5, 2 (round 3) | 51%, 31%, 18% | 50%, 30%, 20% |
| B: 30, 10, 5, 2 | 43%, 38%, 18% | 43%, 37%, 19% |
| C: 35, 12, 7, 3 | 39%, 42%, 19% | 37%, 41%, 21% |
| D: 45, 15, 8, 3 | 31%, 49%, 20% | 30%, 48%, 22% |

Tries 6 to 9, shown 2026-12-19, looking for what felt wrong ("something is wrong here"):

* 6: no lakes at all.
* 7: no lakes at river ends, standalone lakes of 18 to 28 hexes, C. "Still feels off."
* 8: the same with lakes of 8 to 12 hexes, at 5% and at 2%.
* 9: all lake changes of this round taken out, so round 3's lakes, with A and with C. Then the same with rivers in the
  capital drawn in their own blue, without the gold tint.

Try 10, shown 2026-12-19: no lakes, blue rivers in the capital, with A and with C. Open ground in the outer ring is 55% and
54% with A, 42% and 40% with C (4 and 8 players, 400 maps each).

Try 11, shown 2026-12-19. The designer: "the area the capital takes up should probably be normalized between 4 and 8
player". Holds move out where the capital needs the room:

| | Capital, share of the map | Holds: from the market, from each other | Map |
| --- | --- | --- | --- |
| 4 players, until now (capital 1, spacing 8, outer ring 8) | 7 hexes, 1.3% | 5, 7 | 547 hexes |
| 4 players, medium (2, 9, 7) | 19 hexes, 3.5% | 6, 9 | 547 hexes |
| 4 players, matched to 8 players (3, 10, 7) | 37 hexes, 5.9% | 7, 10 | 631 hexes |
| 8 players, until now (4, 6, 10) | 61 hexes, 5.9% | 8, 6 | 1,027 hexes |
| 8 players, smaller (3, 6, 10) | 37 hexes, 3.6% | 8, 6 | 1,027 hexes |

The designer: "Medium is right and that 8 player may need to shrink a little", then "Use both". The trip between
neighbouring holds with 4 players goes from 51 to 60 minutes.

Kept: the medium capital with 4 players and the smaller one with 8, C, blue rivers in the capital ("Keep it
for now"), and roads and starting units that leave the terrain as it
is. Lakes are as in round 3. The designer, 2026-12-20: "we went around and around on the lakes, my current conclusion
is to just remove any changes we made and defer that for later". Lakes are for a later round.

The final generator against round 3, 3,000 seeds per size. "After" has round 3's lakes and the outer towns of #345,
whose roads cross more rivers; without those two it was 42% and 61% split rivers:

| | 4 players, before | after | 8 players, before | after |
| --- | --- | --- | --- | --- |
| Maps where a river is split by a hold, a town, a starting unit or a bridge made shorter | 62% | 56% | 82% | 76% |
| Maps where a bridge made shorter turned water into land | not measured | 9% | not measured | 13% |
| Maps with a starting unit on a bridge | 0% | 38% | 0% | 60% |
| Maps with a river in the capital | 30% (1,000 seeds) | 43% | 63% (1,000 seeds) | 53% |
| Open ground in the outer ring | 52% (400 seeds) | 38% | 51% (400 seeds) | 39% |

Every seed built a map. Holds and towns were always on open ground, no starting unit was walled in and no bridge was longer than 3 hexes.

For a later round: some rivers stop on open ground inside the map. They could run on to the map edge or another river
(not drawn yet).

Shown 2026-12-20, after the round was built, and not in the generator:

* Try 12, an outer ring about 10% open (40% as kept): `map_forest_percent` 100, `map_mountain_percent` 18 and
  `map_hill_group_percent` 30. Over 60 maps per size it is 10% open with 4 players and 12% with 8. Mostly hills, with
  mountains on 14% of the ring.
* Try 13, try 12 with the middle ring (from the capital to the holds) 90% open in both sizes, over 100 maps each. Forests,
  hills and mountains are not painted there at all; the other 10% is river. This needs a generator change, not only
  settings. It gives an open middle with wilderness round it, but the border is a sharp hexagon at the holds.

The designer, 2026-12-20: "the aesthetics of the map generation are fine", and the next tuning should be about what the
map means for gameplay, which may have to wait until more of the mechanics exist.

## Outer towns closer (chosen 2026-12-27, #474)

The designer found outer towns too far from the hold and the main road in the hands-on test of 2026-12-26. Shown: a
longest trip of 90 (as before), 60 or 45 minutes; at most 3 or 2 spaces from the player's main road; and both together.
First as whole maps with markings, which were confusing, then as one map per size of game with the places each limit
allows shaded. The designer chose 60 minutes ("Let's do B"). A limit in spaces from the main road was not chosen, so none
was built.

## Round 5 (kept 2026-12-30, #525)

Aim: where resource deposits lie and how many there are. The designer could not tell by looking, and set the measure:

> How many/which resources are available to be collected by starting towns; How many/which resources are available to be
> collected by outer towns. We need to consider two things, both that each individual player has an overall balanced
> amount of resources (And we may need to weigh resources differently, since wood and food are more easily accessible than
> stone/ore/gold) and that the overall balance between ALL middle ring resources and ALL outer ring resources is correct.

Their answers: no stone, ore or gold in reach from the start; players' totals within 25%; every deposit counts the same;
food and wood count with a small weight. On try 7 they said that a proper balance is hard to determine now, but that it
"puts us in a position where we should be able to adjust things at a later point, as things become clearer".

Before, deposits were drawn at random. The richest player could collect up to 2.6 times as much as the poorest with 4
players and 7 times with 8.

| Try | Change | Candidates that pass, 4 and 8 players |
| --- | --- | --- |
| 1 | Each deposit goes to the player with the least so far, all near outer towns; outer towns chosen for their hills | not recorded |
| 2 | At least 85% of the deposits, because some maps stayed even by having only 6 | not recorded |
| 3 | Deposits within 3 steps of travel. The designer saw some that their town could not reach: 14% and 17% were cut off by water or mountains | 34%, 12% |
| 4 | Hills added where a player is short of them; candidates with uneven roads to the map edge given up early | about 53%, 34% |
| 5 | The hold to market limit and the rules that counted resources for each player dropped | 84%, 67% |
| 6 | Wood only from marked timber spots | 84%, 67% |
| 7 | At least 2 timber spots at the start, a little forest added where there are too few, and marked fish spots | 83%, 58% |

What try 7 gives (360 games with 4 players and 180 with 8, all with a map):

| | 4 players | 8 players |
| --- | --- | --- |
| Richest player above the poorest, average and worst | 9%, 25% | 15%, 23% |
| Stone, ore and gold for each player | 4 to 6 | 3 to 6 |
| Stone, ore, gold for each map | 11.6, 6.4, 3.0 | 20.0, 12.0, 5.0 |
| Players with all 4 timber spots | 95% | 91% |
| Players with no fish | 12% | 16% |
| Average distance of a deposit past the ring of holds, in spaces (before: 4.8 and 6.4) | 5.5 | 7.3 |
| Slowest trip to the market above the fastest, average and worst | 2%, 33% | 6%, 38% |
| Games where one player has all the gold; all the ore | 3.9%; 4.4% | none |

* The designer accepts that one player may have the only source of a kind: "4% is small enough and trading makes it so that
  gold can still be available to all players".
* Trips to the market still count when the best map is picked, so they stay close to even without a limit. "We can test
  that later" (designer).
* Not decided: growing the little added woods into clumps of 3 or 4, and 20 candidates for each game instead of 30.

## Round 6 (kept 2027-01-01, #605)

Aim: a bigger map. The designer first asked what one hex more in both the middle and the outer ring would change. The
middle ring makes every trip to the market and between holds longer, so only the outer ring was widened after that. The
designer on the empty land this leaves behind the outer towns: "it does make a difference because it gives room for camps to
spawn".

Only `map_outer_width_hexes` changed. Averages over 50 games (40 for 8 players with 6 more); every game got a map:

| | 4 players: before, 4 more (kept), 6 more | 8 players: before, 2 more, 4 more, 6 more (kept) |
| --- | --- | --- |
| Hexes on the map | 547, 919, 1,141 | 1,027, 1,261, 1,519, 1,801 |
| Map edge to hold along the main road, the warning a siege gives, minutes | 54, 85, 96 | 76, 91, 106, 120 |
| Outer towns to the map edge, hexes | 2.2, 5.0, 6.6 | 4.0, 5.7, 7.5, 9.2 |
| Hexes where a camp could form once every town is claimed | 91, 330, 491 | 155, 322, 507, 706 |
| Land outside the capital that no hold or town can build on | 21%, 47%, 56% | 20%, 34%, 44%, 52% |
| Candidates that meet every rule | 83%, 93%, 95% | 58%, 70%, 78%, 81% |

* The designer chose 6 more with 8 players ("I think I prefer the +6 most") and 4 more with 4 players, which gives each
  player about as much land: 230 and 225 hexes.
* Trips to the market, between holds and to the outer towns, the number of deposits and the mix of ground stay as they were.
* The numbers of raiders, camps and deposits do not grow with the map. Raiders are spread over about 65% more ground with 4
  players and 75% with 8. To be judged after playing.

## Tried and dropped

* 2027-01-01 (round 6): one hex more in the middle ring as well (`map_hold_spacing_hexes` 10 with 4 players, 7 with 8). Not
  chosen: hold to market took 5 minutes longer, and hold to the next hold 10 minutes with 4 players and 6 with 8.
* 2027-01-01 (round 6): with 8 players and 4 hexes more, a rougher outer ring: 20% open, 50% rough and 30% impassable
  (`map_mountain_percent` 22, `map_forest_percent` 70) instead of 39%, 42% and 19%. Not chosen; no reason given.
* 2026-12-28 (round 5): these rules of #394 and #395, each dropped by the designer. Room for 4 farms (now 1, as every
  player gets a starting farm, #506). Forest near at least 2 or 3 players: timber spots replace it. A deposit of each kind
  near at least 2 or 3 players, a deposit near every player's outer towns, and two kinds near outer towns: even totals are
  enough. At most 35% longer from hold to market: every hold is as many spaces from the market.
* 2026-12-28 (round 5): limits in minutes for the outer towns. Travel speed may change a lot later, and steps do not depend
  on it.
* 2026-12-28 (round 5): wood from the outermost layer of each forest only. Not chosen over marked timber spots.
* 2026-12-28 (round 5): `map_deposit_outer_percent`, the share of deposits past the starting towns. All of them now lie out
  of reach of the holds and starting towns.

* 2026-12-19: a town takes a dry hex whenever there is one, and a river bends around a hold's own hex (round 4, try 1).
  Together they left a split river on only 3% and 5% of maps. Dropped by the designer after seeing both.
* 2026-12-19 and 2026-12-20: every kind of lake tried in round 4, and then no lakes at all; round 3's lakes kept: apart from rivers (A), on every river (B), one for
  every river (C), only where a river stops inside the map (D), standalone ones of 6 to 10, 8 to 12, 12 to 18 and 18 to
  28 hexes, and end lakes sized by the river's width (5 to 7 or 8 to 12 hexes for each hex). D was built and taken out
  again. Dropped because the maps still felt off with them. How D was built: rivers are painted before lakes, and a
  river whose length runs out inside the map grows a lake clump from where it stops, sized by its average width over its
  last six steps (`map_river_lake_min_hexes` and `map_river_lake_max_hexes` hexes for each hex of width). That lake keeps 2
  hexes from other water and stays off the capital, its rim, the map edge and holds; where it does not fit, the river runs
  on a step and tries again. A river that reaches another river or its lake ends there. The other lakes are placed after,
  each with up to 30 tries at a place at least 2 hexes from all water. No lakes was built and
  then dropped on 2026-12-20, when the designer deferred lakes to a later round.
* 2026-12-19: a 4-player capital of 37 hexes with holds 7 hexes from the market (round 4, try 11). Not chosen over the
  medium one. The 8-player capital shrank by a ring instead.
* 2026-12-19: a less full (B) and a fuller (D) outer ring (round 4, try 5). Not chosen over C; no reason given.
* 2026-12-19: a percentage of terrain for each ring, with a number of features per player (round 3). Dropped: terrain was
  spread evenly within the outer ring instead of getting rougher towards the map edge, ranges were shorter and forests
  looked worse. "The old method is better."
* 2026-12-19: one river width for both sizes, starting 1 or 2 wide and 3 wide for at most 2 steps in a row (round 2, tries 1
  and 2). Dropped: the large map looks better with wider rivers, the small one with narrower ones. Round 3 brought it
  back for 8 players; 4 players keep 1 or 2 wide.
* 2026-12-19: rivers always 2 or 3 wide with 8 players (round 2, try 3). Not chosen over 1 to 3 mixed.
* 2026-12-18: rough and impassable terrain rolled hex by hex, with odds rising outward (`map_rough_percent_*`,
  `map_impassable_percent_*`). Dropped for the terrain features (#346): it looked like confetti. The saved sets
  `small-4-players` and `small-8-players` were rewritten with the new settings, so they no longer give the maps of round 1;
  their ring settings are unchanged. Round 2 set the river width of the 4-player set to 2.
* 2026-12-18: hills only beside mountains, and lakes stored as River, in the first prototype of #346. Dropped by the
  designer's words above.
* 2026-12-18: one shared set of settings for every player count. Dropped: the sizes pull in different directions.
* 2026-12-18: 12-player maps (safe area 8, 12 or 16). Dropped with the 12-player size, see round 1.
* 2026-12-18: the medium and large layouts. 4 players: holds 10 apart with safe area 3, 14 apart with 5. 8 players:
  holds 8 apart with safe area 7, 10 apart with 9. Dropped because Small felt the most correct.
* 2026-12-18: Small with an outer ring of 5 hexes at 4 players and 7 at 8 players. Dropped for a ring 3 hexes deeper,
  to leave room to expand past the starting towns.

One line per attempt: date, what was changed, why it was dropped, and the saved set if there is one.
