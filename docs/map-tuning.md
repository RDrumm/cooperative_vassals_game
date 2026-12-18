# Map tuning log

What the maps should feel like, what they are now, and what was tried. Update it in every tuning round.

## Drawing maps

In the project folder, in PowerShell or Git Bash:

```powershell
node server/scripts/map-workbench.ts
```

That draws seeds 1 to 3 for 4, 8 and 12 players, one page per player count. A small window opens and closes by itself.
The pages land in `build/map-workbench/<date>_<time>/`, for example `8-players.png`. They are never committed.

| Wanted | Add to the command |
| --- | --- |
| Other player counts or maps | `--players 6 --seeds 1-6` |
| Compare settings side by side | `--variant default --variant map_town_distance_hexes=4` |
| Several settings in one variant | `--variant map_town_distance_hexes=4,map_towns_per_domain=4` |
| Save a variant under a name | `--variant map_town_distance_hexes=4 --save far-towns` |
| Draw a saved set again | `--variant far-towns` |
| A saved set with one more change | `--variant far-towns,map_towns_per_domain=3` |
| See the saved sets | `--list` |
| Bigger maps, with terrain pictures | `--map-size 1800` |

* The maps come from the real generator and are drawn by the game's own map code, zoomed all the way out, without fog.
* The green dots are the starting units. No hold is outlined, because the page belongs to no player.
* Settings the generator cannot build are shown in red on the page, and the other maps are still drawn.
* `--save` saves only when the whole command is right and every map asked for can be drawn.
* Saved sets live in `docs/map-settings/` and are committed. Each holds every `map_*` setting.
  They do not hold generator code: after a code change, the same set can give a different map.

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

Planned in #345 (outer towns) and #346 (terrain shapes).

## Current settings

The defaults in `server/src/world/ruleset.ts` (all placeholders but the spacing, towns and starting units).

| Setting | Value |
| --- | --- |
| `map_hold_spacing_hexes` | 10 |
| `map_capital_radius_base_hexes` | 1 |
| `map_capital_radius_players_per_hex` | 4 |
| `map_outer_width_base_hexes` | 3 |
| `map_outer_width_players_per_hex` | 2 |
| `map_towns_per_domain` | 2 |
| `map_town_distance_hexes` | 3 |
| `map_rough_percent_at_holds` | 10 |
| `map_rough_percent_at_edge` | 50 |
| `map_impassable_percent_at_holds` | 3 |
| `map_impassable_percent_at_edge` | 25 |
| `map_starting_scouts` | 1 |
| `map_starting_soldiers` | 1 |
| `map_starting_builders` | 1 |

## Round 1 (in progress, started 2026-12-18)

Nothing is kept yet. Aim: holds and starting towns just outside the safe area, at every player count.

* The hold ring grows much faster with the player count than the safe area. Today the holds are 5, 10 and 16 hexes
  outside the safe area at 4, 8 and 12 players.
* Three sets shown at 12 players (safe area 16, 8 and 12; holds 10, 6 and 8 apart) cannot be built with those same
  settings at 4, 6, 8 or 10 players: the safe area swallows the holds.
* Idea being shown: a fixed gap of 4 hexes between the safe area and the holds, so the safe area's size follows from
  the hold ring. It is drawn with a different `map_capital_radius_base_hexes` per player count; the generator has no
  such setting yet. 4 is the smallest gap that fits starting towns 3 hexes from their hold.

* Designer, 2026-12-18, on seeing today's map beside a fixed gap with holds 8 and 10 apart: one tuning variable for all
  player counts "is probably folly". They are thinking of allowing only 4, 8 or 12 players and tuning each size on its
  own. Not settled yet: a game that starts with another number of players (design MH-23).
* Next, 4 players first. Shown: holds 8 apart with safe area 1, 10 apart with 3, and 14 apart with 5, all with a gap
  of 4.

* Designer, 2026-12-18: 12 players is dropped for now and becomes a stretch goal (SG-05), because it would be
  exceptionally hard to balance. Games have 4 or 8 players, and each size is tuned on its own. The generator still
  accepts 4 to 12 until the round's settings are built.
* 8 players, shown: holds 6 apart with safe area 4, 8 apart with 7, and 10 apart with 9, all with a gap of 4.

* Designer, 2026-12-18: Small "feels the most correct for both for now". Saved as `small-4-players` (holds 8 apart at
  5 hexes from the market, safe area 1) and `small-8-players` (holds 6 apart at 8 hexes, safe area 4). Use each only at
  its own player count. Both built a map for all of 500 seeds.
* Next, how deep the outer ring is: shown as it is (5 hexes at 4 players, 7 at 8 players) and 3 hexes deeper.

* Designer, 2026-12-18: "Go deeper". The outer ring is 8 hexes at 4 players and 10 at 8 players; both saved sets are
  updated.

## Tried and dropped

* 2026-12-18: one shared set of settings for every player count. Dropped: the sizes pull in different directions.
* 2026-12-18: 12-player maps (safe area 8, 12 or 16). Dropped with the 12-player size, see round 1.
* 2026-12-18: the medium and large layouts. 4 players: holds 10 apart with safe area 3, 14 apart with 5. 8 players:
  holds 8 apart with safe area 7, 10 apart with 9. Dropped because Small felt the most correct.
* 2026-12-18: Small with an outer ring of 5 hexes at 4 players and 7 at 8 players. Dropped for a ring 3 hexes deeper,
  to leave room to expand past the starting towns.

One line per attempt: date, what was changed, why it was dropped, and the saved set if there is one.
