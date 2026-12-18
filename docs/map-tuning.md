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
| Bigger maps, with terrain pictures | `--map-size 1800` |

* The maps come from the real generator and are drawn by the game's own map code, zoomed all the way out, without fog.
* The green dots are the starting units. No hold is outlined, because the page belongs to no player.
* Settings the generator cannot build are shown in red on the page, and the other maps are still drawn.
* `--save` saves only when the whole command is right and every map asked for can be drawn.
* Saved sets live in `docs/map-settings/` and are committed. Each holds every `map_*` setting, for one
  size of game (`--list` shows which).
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

The defaults in `server/src/world/ruleset.ts`, kept by the designer on 2026-12-18 (round 1, #350). Each size of game has
its own layout, saved as `small-4-players` and `small-8-players`.

| Setting | 4 players | 8 players |
| --- | --- | --- |
| `map_hold_spacing_hexes` | 8 | 6 |
| `map_capital_radius_hexes` | 1 | 4 |
| `map_outer_width_hexes` | 8 | 10 |

The same for both sizes (placeholders, but for the towns and starting units):

| Setting | Value |
| --- | --- |
| `map_towns_per_domain` | 2 |
| `map_town_distance_hexes` | 3 |
| `map_rough_percent_at_holds` | 10 |
| `map_rough_percent_at_edge` | 50 |
| `map_impassable_percent_at_holds` | 3 |
| `map_impassable_percent_at_edge` | 25 |
| `map_starting_scouts` | 1 |
| `map_starting_soldiers` | 1 |
| `map_starting_builders` | 1 |

What that gives, averaged over 20 maps (travel by road, with today's unit speed):

| | 4 players | 8 players |
| --- | --- | --- |
| Hold to market | 5 hexes, 25 minutes | 8 hexes, 40 minutes |
| Hold to the next hold | 7 to 8 hexes, 50 minutes | 6 hexes, 52 minutes |
| Hold to the map edge | 8 hexes, 58 minutes | 10 hexes, 73 minutes |
| Hexes beyond the holds, per player | 114 | 101 |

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

## Tried and dropped

* 2026-12-18: one shared set of settings for every player count. Dropped: the sizes pull in different directions.
* 2026-12-18: 12-player maps (safe area 8, 12 or 16). Dropped with the 12-player size, see round 1.
* 2026-12-18: the medium and large layouts. 4 players: holds 10 apart with safe area 3, 14 apart with 5. 8 players:
  holds 8 apart with safe area 7, 10 apart with 9. Dropped because Small felt the most correct.
* 2026-12-18: Small with an outer ring of 5 hexes at 4 players and 7 at 8 players. Dropped for a ring 3 hexes deeper,
  to leave room to expand past the starting towns.

One line per attempt: date, what was changed, why it was dropped, and the saved set if there is one.
