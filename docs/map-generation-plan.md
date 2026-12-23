# Map generation plan

**Status: approved by the designer on 2026-12-23, not yet built.** It says which rules every map must meet and how the
generator will meet them (#394, then #395). `docs/architecture.md` describes the generator as it is now,
`docs/map-tuning.md` is about how maps look, and `docs/resource-outline.md` has the resources. When both issues are
built, move what still holds into `docs/architecture.md` and delete this file.

## Why

The generator paints terrain, then fits towns and roads into it at random, and accepts any map it can build. Nothing
compares the players' positions, and nothing knows about resources. Every mechanic that depends on the map would add to
that. The designer wants a method that keeps working as more is asked of it.

## Rules for every map

Travel limits are how much longer the slowest player's trip is than the fastest's on the same map. They are percentages,
not minutes, because travel speeds will be tuned again for players who log in every day or two.

| Rule | Limit |
| --- | --- |
| Hold to market | 35% |
| Hold to starting towns (average of a player's towns) | 35% |
| Hold to outer towns (average of a player's towns) | 50% |
| Map edge to hold along the main road, which is the warning a siege gives | 80%, a loose limit |
| Hold to neighbouring hold | None: some players may be more entangled than others |
| Resources | The rules in `docs/resource-outline.md` |

* "Near" in the resource rules is a Wagon trip of at most 30 minutes from the source to the town, a placeholder.
* The shortest and longest trip to an outer town (`map_outer_town_*_minutes`) stay as they are.
* Uneven terrain and resources are wanted. Only the rules above limit them.

What stays: every game gets a new random map, for 4 or 8 players, on hexes. The terrain types, colours, capital and market
stay, and rough and impassable ground is more common farther from the centre. The rings are a means to that and to the
travel times, not a goal of their own.

## Method

1. **Holds and terrain** as now, so the tuned look stays.
2. **Towns and roads, chosen fairly** (#394): places are compared across all players for even trips, with room for farms
   near the starting towns and hills near the outer towns.
3. **Resource deposits** (#395): stone, ore and gold are placed on top of the terrain, by the resource rules.
4. **Check and pick** (#394): many candidate maps are made off the server's main thread, those that break a rule are
   rejected, and the most even one is kept.

A new mechanic adds a rule or a part of the score, and a test over many seeds shows whether it breaks an older one.

## What was measured

Generator version 6, default settings, 2026-12-23. The scripts were throwaway and are not in the repository.

How much longer the slowest player's trip is than the fastest's (3,000 seeds; edge to hold 1,500):

| | 4 players: typical, worst | 8 players: typical, worst |
| --- | --- | --- |
| Hold to market | 17%, 133% | 25%, 125% |
| Hold to starting towns | 33%, 217% | 50%, 183% |
| Hold to outer towns | 60%, 175% | 87%, 200% |
| Map edge to hold | 44%, 143% | 50%, 120% |

Meeting the market limit does not even out the trip from the edge: 43% and 50% on the maps that do.

Maps that pass (1,200 seeds; only whether suitable ground exists, no deposits were placed):

| | 4 players | 8 players |
| --- | --- | --- |
| Market and town limits | 17% | 1.6% |
| Open ground for 4 farms near each player's starting towns | 98% | 97% |
| Hills near an outer town of every player | 68% | 51% |
| All resource rules checked | 65% | 50% |
| Those and the market and town limits | 11% | 1.3% |

So choosing among random maps is not enough with 8 players, and towns have to be placed with the rules in mind. That step
has not been tried yet. A map takes about 2 ms (4 players) or 5 ms (8 players) to make, without checking it.

## Not chosen

* **More settings on the current generator:** settings move averages and guarantee nothing about one map.
* **Towns and resources first, terrain shaped around them:** the most control, but the tuned look would have to be redone.
  It is the fallback if step 2 is not enough.
* **The same slice for every player:** very even, but it removes the asymmetry the designer wants.
* **Wave function collapse:** good at which hexes may touch, weak at rules about the whole map.
* **Evolving maps over many generations:** more complex than these rules need.
