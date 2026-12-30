# Resource outline

**Status: settled by the designer on 2026-12-23, updated with their answers of 2026-12-27 and 2026-12-28.** It says what the map generator needs to
know to place resources (Milestone 7A). `docs/design.md` records the decisions (section 5, MH-25 and
the 2026-12-23 and 2026-12-27 rows of its decision log); this file has the detail. All numbers are placeholders.

Marks: **[D]** in `docs/design.md` before this outline, **[You]** said or agreed to by the designer, **[S]** a suggestion the
designer accepted as a starting point when settling the outline, without confirming it item by item.

## Resources

Raw resources come from the map, refined ones are made from raw in towns and are open to everyone, and advanced ones
need a special building that only some players have [You].

| Tier | Resource | What spends it | Made by | Where on the map | Who gets it |
| --- | --- | --- | --- | --- | --- |
| Raw | Grain | Food; Horses [S] | Farm [You] | Open ground, mostly inner [S] | Room for 4 farms across both starting towns, guaranteed; everyone starts with 1 farm [You] |
| Raw | Fish | Food [S] | Fishery [S] | Beside a river or lake [You], inner or outer [S] | Common, not guaranteed; the one resource a single player may have alone, since it only makes food [You] |
| Raw | Logs | Wood [S] | Lumber camp [S] | Forest, inner and outer [S] | Common, not guaranteed: a player without forest trades for wood; everyone starts with a small stock of wood [You] |
| Raw | Stone | Cut stone [S] | Quarry [You] | Deposits on hills [S], mostly outer [S] | Several players, never just one [You] |
| Raw | Ore | Metal [S] | Mine [S] | Deposits on hills beside mountains [You], mostly outer [S] | Several players, never just one [You] |
| Raw | Gold | Training basic Soldiers [You]; unit upkeep, maybe off-map goods at the market [You, not final] | Population of holds and towns, automatically; also gold mines [You] | Mines: rare deposits on outer hills [S] | Population gold: everyone. Mines: several players, never just one [You] |
| Refined | Food | Stored for sieges [D]; training basic Soldiers [You]; unit upkeep [S] | Grain or fish [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Wood | Training basic Soldiers [You]; buildings, weapons, tools [S] | Logs [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Cut stone | Stronger buildings, fortifications [S] | Stone [S] | - | Everyone can refine it, in their towns [You] |
| Refined | Metal | Weapons, tools, fortifications [S] | Ore [S] | - | Everyone can refine it, in their towns [You] |
| Advanced | Weapons | Makes Soldiers stronger; one-time or lasting cost undecided [You] | Smithy: metal and wood [S] | - | 1 maker per 4 players [You] |
| Advanced | Horses | Faster bearers, later cavalry [You] | Stable: grain [S] | - | 1 maker per 4 players [You] |
| Advanced | Tools | Faster repairs, better production [You] | Workshop: metal and wood [S] | - | 1 maker per 4 players [You] |
| Advanced | Fortifications | Stronger hold in a siege [You] | Mason's yard: cut stone and metal [S] | - | 1 maker per 4 players [You] |

"Inner" is the ring with the holds and starting towns; "outer" is the ring with the outer towns.

## Rules for the map generator

1. Place deposits of stone, ore and gold. Grain, fish and logs come from the terrain itself.
2. Nothing is built on mountains, rivers or lakes, only beside them; ore lies in hills beside mountains [You]. Stone and
   gold deposits also go on hills [S].
3. The inner ring leans towards what basic units and expansion need; the outer ring towards what improves an
   established military or economy [You].
4. Every player has room for 4 farms in total near their two starting towns [You].
5. Stone, ore and gold each have at least 2 separate deposits, near different players (3 with 8 players) [You].
6. At least 2 players (3 with 8 players) have forest near their towns, so wood can always be traded for [S, from the
   same access rule].
7. Every player has at least one stone, ore or gold deposit near their outer towns, not the same kind for everyone
   [You].
8. "Near" means within the building range, 3 spaces (config), of one of that player's starting or reserved outer towns;
   for farms, the 6 spaces next to a starting town [You]. A road on the space does not matter for farms and forest, and a
   forest counts only for the player whose hold or town is closer to it than anyone else's [You]. No deposit is on a road,
   and each is within exactly one player's building range [You].
9. Every player starts with one farm [You], placed near a starting town [S].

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
  line's stored goods can be sent back to the hold [You].
- Supply Wagons from the hold also claim outer towns and bring building materials [You]. The claim uses up its
  materials; they never enter the town's store [You]. Sending one needs no bearer
  (assumed, not decided by the designer).
- Raids take a portion of what a town, building or build site stores. The hold's supply is safe [You].
- A building shows the route its Wagons will take. Wagons leave a path that is very slightly faster than the ground
  under it, so later routes tend to share it [You, as an idea].
- A player builds only within 3 spaces (config) of their hold or a town they own, never in the capital; farms only right
  next to a town. Of other sources, a space two players can reach belongs to the closer one, and with a tie to nobody
  [You].
- Every player sees every deposit from the start. A deposit is one space, so it holds one building [You].
- Sources never run out [You].

## Buildings

- For a resource building, a Wagon brings the materials from the hold to a build site, and a Builder standing there
  builds over time. The build site exists on the map like a building and can be raided [You].
- Each player is dealt one special building at random at the start, with no other bonus for now [You].
- Advanced buildings have an on/off toggle for now; basic refining needs no action [You].
- Basic Soldiers need no weapons: they cost food, wood and gold [You].
- Everyone starts with a small stock of wood, enough for a few first buildings or units [You].

## Left for later (the map does not depend on it)

Where special buildings stand and how they get their goods, off-map goods at the market, whether weapons are a lasting
cost, path details, and all costs, amounts, rates, caps and intervals.
