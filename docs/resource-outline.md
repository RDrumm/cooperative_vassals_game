# Resource outline

**Status: settled by the designer on 2026-12-23, updated with their answers of 2026-12-27 and 2026-12-28 and with map tuning round 5 (#525).** It says what the map generator needs to
know to place resources (Milestone 7A). `docs/design.md` records the decisions (section 5, MH-25 and
the 2026-12-23, 2026-12-27 and 2026-12-28 rows of its decision log); this file has the detail. All numbers are placeholders.

Marks: **[D]** in `docs/design.md` before this outline, **[You]** said or agreed to by the designer, **[S]** a suggestion the
designer accepted as a starting point when settling the outline, without confirming it item by item.

## Resources

Raw resources come from the map, refined ones are made from raw in towns and are open to everyone, and advanced ones
need a special building that only some players have [You].

| Tier | Resource | What spends it | Made by | Where on the map | Who gets it |
| --- | --- | --- | --- | --- | --- |
| Raw | Grain | Food; Horses [S] | Farm [You] | Open ground, mostly inner [S] | Room for 1 farm next to a starting town, guaranteed; everyone starts with 1 farm [You] |
| Raw | Fish | Food [S] | Fishery [S] | Marked fish spots on rivers and lakes [You], inner or outer | Common, not guaranteed [You] |
| Raw | Logs | Wood [S] | Lumber camp [S] | Marked timber spots in forest [You], inner and outer | At least 2 spots in reach from the start, guaranteed; everyone also starts with a small stock of wood [You] |
| Raw | Stone | Cut stone [S] | Quarry [You] | Deposits on hills [S], outer only [You] | Nearly always several players, not guaranteed [You] |
| Raw | Ore | Metal [S] | Mine [S] | Deposits on hills beside mountains [You], outer only [You] | Nearly always several players, not guaranteed [You] |
| Raw | Gold | Training basic Soldiers and Scouts [You]; unit upkeep, maybe off-map goods at the market [You, not final] | Population of holds and towns, automatically; also gold mines [You] | Mines: rare deposits on outer hills [S] | Population gold: everyone. Mines: nearly always several players, not guaranteed [You] |
| Refined | Food | Stored for sieges [D]; training basic Soldiers and Scouts [You]; unit upkeep [S] | Grain or fish [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Wood | Training basic Soldiers [You]; buildings, weapons, tools [S] | Logs [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Cut stone | Stronger buildings, fortifications [S] | Stone [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Metal | Weapons, tools, fortifications [S] | Ore [S] | - | Everyone can refine it, in their towns [You] |
| Advanced | Weapons | Makes Soldiers stronger; one-time or lasting cost undecided [You] | Smithy: metal and wood [S] | - | 1 maker per 4 players [You] |
| Advanced | Horses | Faster bearers, later cavalry [You] | Stable: grain [S] | - | 1 maker per 4 players [You] |
| Advanced | Tools | Faster repairs, better production [You] | Workshop: metal and wood [S] | - | 1 maker per 4 players [You] |
| Advanced | Fortifications | Stronger hold in a siege [You] | Mason's yard: cut stone and metal [S] | - | 1 maker per 4 players [You] |

"Inner" is the ring with the holds and starting towns; "outer" is the ring with the outer towns.

## Rules for the map generator

1. Place deposits of stone, ore and gold, and mark timber and fish spots [You]. Grain comes from the terrain itself.
2. Deposits lie on hills [S], ore on hills beside mountains [You], timber in forest and fish in rivers and lakes [You].
   None is on a road.
3. The inner ring leans towards what basic units and expansion need; the outer ring towards what improves an
   established military or economy. So no stone, ore or gold is in reach of a hold or starting town [You].
4. What each player can collect in all is close: the richest at most 25% above the poorest. Every deposit counts the same,
   timber, fish and farm spaces less [You].
5. Every player has at least 2 timber spots in reach of their hold and starting towns [You].
6. Every player has room for at least 1 farm on the 6 spaces next to their starting towns, for rule 9. A road on the
   space does not matter [You].
7. Who gets which kind is not ruled: one player may have the only source, and the others trade for it [You].
8. A marked spot is "near" within 3 steps of travel (config) of that player's hold, starting or reserved outer towns, around
   water and mountains without a road. It is also within exactly one player's building range, 3 spaces in a straight line
   [You].
9. Every player starts with one farm [You], right next to a starting town. The server places it when the game is made, on
   the first suitable space in the map's order; the generator only keeps room for it (rule 6) [You, 2026-12-31].

## How resources move

Intervals, rates, caps and the portion a raid takes are placeholders in the ruleset config.

- Goods go by Wagon from the building to the nearest town its owner holds. A longer route is more dangerous [You].
- Towns refine. Each has its own store without a limit. Goods being refined stay in the town, and everything not being
  used goes to the hold by Wagon at regular intervals, the gold of the town's population included [You].
- Only the raw surplus a town cannot keep up with goes to the hold unrefined. What does not fit in the hold's supply
  is lost [You]. The gold of the hold's own population goes straight into the supply [You].
- A town asks for goods from the hold itself, and they come by Wagon. The player sets how much a day on the town's
  panel, for each refining line, at once and without a bearer [You]: 24, 12, 6, 3 or none, delivered in sets of 3, never
  more than the line's storage has room for. A new raw line starts at 12 a day [You].
- Towns send their Wagons, and requested goods leave the hold, every 3 game hours, the same times for all [You]. A
  line can be disabled: its stored goods join the town's surplus and nothing is added to its storage [You].
- Supply Wagons from the hold also claim outer towns and bring building materials [You]. The claim uses up its
  materials; they never enter the town's store [You]. Sending one needs no bearer
  (assumed, not decided by the designer).
- Raids take a portion of what a town, building or build site stores. The hold's supply is safe [You].
- A building shows the route its Wagons will take. Wagons leave a path that is very slightly faster than the ground
  under it, so later routes tend to share it [You, as an idea].
- A player builds only within 3 spaces (config) of their hold or a town they own, never in the capital; farms only right
  next to a town. Lumber camps and fisheries go only on marked spots, and every marked spot is in one player's range
  only. A fishery stands on the water, and its Builder on a space beside it [You].
- Every player sees every deposit and every timber and fish spot from the start. Each is one space, so it holds one
  building [You].
- Sources never run out [You].

## Buildings

- For a resource building, a Wagon brings the materials from the hold to a build site, and a Builder standing there
  builds over time. The build site exists on the map like a building and can be raided [You].
- A finished resource building sends a set amount of its raw good to the nearest town at each of the towns' 3-hour
  moments and stores nothing. It costs wood only [You, 2026-12-31].
- Each player is dealt one special building at random at the start, with no other bonus for now [You].
- Advanced buildings have an on/off toggle for now; basic refining needs no action [You].
- Basic Soldiers need no weapons: they cost food, wood and gold [You]. Scouts cost food and gold [You].
- Everyone starts with a small stock of wood, enough for a few first buildings or units [You].

## Left for later (the map does not depend on it)

Where special buildings stand and how they get their goods, off-map goods at the market, whether weapons are a lasting
cost, path details, and all costs, amounts, rates, caps and intervals.
