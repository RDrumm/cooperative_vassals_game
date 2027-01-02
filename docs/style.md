# Visual style (#391)

The map look is decided (try 10, "keep this", 2026-12-27); the real game built from it is in "In the game" below. So are the menus (player's colour), the player colours and the font (tries M1 to M4).

## Aim

The designer, 2026-12-27: "a fantasy Advance Wars, with simple sprites". The hex map stays. Reference games, most important first: Advance Wars (above all Dual Strike), Crying Suns,
Endless Legend, Civilization 5, Unity of Command 2.

## What the designer wants (their words, 2026-12-27)

Notes for this issue and for the final look in Milestone 8B. The quotes are the designer's.

- **Terrain fills the space and blends in.** Toen's terrain "fills the space and is kind of blended at the edges of
  it"; the hills in Tiny Battle "stick out of the terrain like sore thumbs, they look like pimples on the flat
  ground". Light and dark sides are good. Terrain icons should be "more numerous and take up more of the space", a
  "combination of features instead of just one". Hills orange-brown; sand-coloured ones "look like desert".
- **Units: "minimal detail with a solid silhouette".** Of the examples, Tiny Dungeon's figures were liked best for this,
  but they are "too childish/cartoony".
- **Player colour is part of the unit.** "I definitely like the idea of each player getting their own color which is
  represented on their units." Advance Wars also gives every faction its own sprites: "a bridge too far for now".
- **Holds and towns: "a combination of distinct buildings"** with "a lot going on", as in Toen's town and city. The hold
  must not be cartoony. MiniWorld's buildings and paths were liked too.
- **The edge of every hex is easy to tell**, also in hills and forests, but soft: a thin see-through line that blends in,
  as on the plains and lakes.
- **No visible eyes** on the figures; helmets instead.
- **Roads** are cobblestone on open ground and dirt in rough terrain, and easy to see on both. They run under the terrain, not on top, and look the same straight and diagonal.
- **Crisp, not "blurry"** (said of Tiny Battle, which was otherwise "almost right"; it was shown as a stretched
  screenshot, so the scaling may be the cause).

How to show the designer a try: pictures side by side, on the real map where possible. Real art and yes/no sorting
worked; descriptions in art terms and figures drawn by hand in code did not.

## Tried

| Try | What | Result |
|-----|------|--------|
| 1 | Three families: parchment map, painted board game, dark war table | All dropped: none was what the designer had in mind. |
| 2 | Pixel-art tiles, outlined sprites, boxy blue menus | Terrain fine. Soldier and goblin too detailed, town and hold not detailed enough, terrain icons too few and small. |
| 3 | Simple unit sprites, detailed hold and town, several larger terrain icons per hex | Terrain and town good. Dropped: sand-coloured hills (looked like desert), the bright cone-roofed hold (too cartoony), outlined roads drawn over the terrain (straight and diagonal edges looked different), flat front-facing units. |
| 4 | Orange-brown hills, grey stone hold, dirt roads under the terrain; units as D marching figures, E plain tall figures or F badges | None of the unit styles stood out. Dropped drawing figures by hand in code; reacting to real art instead. |
| 5 | Real art sets side by side (previews only) | Yes: Toen's Medieval Strategy, closest so far, units not perfect yet. Partly: MiniWorld (buildings and paths yes, units no), Kenney Tiny Battle (almost right, but looks "blurry"). No: Kenney Tiny Town and Tiny Dungeon, Kenney Medieval RTS, Wesnoth-style sprites. |
| 6 | Toen's art on a real generated map: terrain joined across hexes, roads under it, orange-brown hills and a goblin recoloured from Toen's sprites, simplified and outlined units and roofs in the player's colour | Good enough for now ("not perfect, but it doesn't need to be at this point"). Two changes asked: the edge of a hex must be easy to tell in hills and forests, and no visible eyes. |
| 7 | Try 6 with dark hex edges over rough terrain (three strengths to compare) and helmets or a low hat over the eyes | **Units: "good, keep them".** Dropped: the dark edges, too harsh; the soft ones of the plains and lakes are "perfect". |
| 8 | Soft, thin hex edges in rough terrain too, with the pattern beside them calmed so the line shows (three strengths) | "The outlines are good now." Dropped: one dirt road everywhere, almost impossible to see in the hills. |
| 9 | Grey cobblestone roads on open ground, pale dirt roads with dark sides in rough terrain | Dropped: the dark sides, too harsh, above all in the hills. Asked: a hold closer to the cobblestone's colour. |
| 10 | Dirt roads whose sides are only a little darker than the ground; the hold's walls in the grey of the cobblestone | **Map look: "keep this" (2026-12-27).** |

### Menus and text

| Try | What it was | Result |
| --- | --- | --- |
| M1 | Three styles on the game's real buttons and texts, nothing moved: blue command boxes, parchment and wood, stone and steel | No style picked. The designer's idea: menus in the player's own colour. |
| M2 | Menus in the player's colour, all eight colours: A everything coloured, B stone menus with coloured edges and main button. The connection warning is black and yellow stripes, so it can't be mistaken for a player's menu | **"A: fully coloured" (2026-12-27).** B dropped. Yellow changed afterwards to real yellow with dark text, because darkened it looked brown. |
| M3 | **Red belongs to the enemies, so no player is red** (the designer, 2026-12-27). Goblins in red; the connection warning is red again; black or lime green as the eighth player colour | **"Black" (2026-12-27).** Lime green dropped. Player colours: blue, black, yellow, purple, teal, orange, white, pink. |
| M4 | Fonts (all SIL Open Font License): today's Open Sans, Pixelify Sans, Jersey 20, Alegreya Sans, and two mixes with pixel letters on buttons and titles only. Seen: Pixelify's 2 looks like an 8; Alegreya Sans needs its lining digits, or 0 looks like o | Dropped: everything with Pixelify Sans, and Jersey 20 for all text. Left: Open Sans, Alegreya Sans, and Jersey 20 on buttons and titles with Alegreya Sans for reading. **Chosen: Open Sans, the font the engine already has ("my favorite", 2026-12-27).** The main button is shaded like a pressed button (one dark edge in its own colour), without white and grey bars. |

### In the game

| Try | What it was | Result |
| --- | --- | --- |
| G1 | The kept look built into the game. New here, not seen in a mock-up: broken roads have gaps, with scorched spots at a damaged space; bearers are letters with a seal in the player's colour; another seat's units show its seat number; place names are larger than hex numbers and stay bright in the fog; a lake's glints lie flat and a river's run slantwise; around the map is dark grey-blue, because a blue page looked like water | "Keep this" (2026-12-27), then two remarks: the capital "looks like a desert" but is the densest city on the map, and mountains with a road through them lack peaks and look like hills. |
| G2 | The capital is paved and packed with houses and towers along its streets, with brown roofs (no player is brown). Peaks stand right up to a road, and rock is greyer than the hills | **"Keep this" (2026-12-27).** |

Known limit: a black player's roofs are close to the grey ones of an unclaimed town. The flag tells them apart, since only
a claimed town has one.

## Building ranges (#521)

Each player's building range, shown only when zoomed out past the opening view (`MapBorders.BORDER_HEXES_ACROSS`, about
11 hexes across against the opening view's 9). The designer, 2027-01-01: "Clear but calm" in attention, and "I want it to
lightly tint the tiles inside it the color of the faction while visible" and "the border/tint drawn over everything else".

- **Tint:** every space inside, even, 13% of the owner's colour; black takes its darker shade at 19.5%.
- **Line:** 1.3 UI units of colour on a 2.4 dark outline, its middle 1.3 inside the area's edge, so two neighbouring lines
  both show. Black: a near-black line on a light grey rim. One outline round each player's spaces, none inside.
- **Layering:** over everything on the map; buttons, bars, menus and panels lie above.
- **Who:** players only. Owners are told apart by colour alone (`docs/ui-guide.md`).

| Tried | Result |
|-------|--------|
| Full ranges of two players crossing each other, or the shared spaces hatched | Dropped: crossing lines don't say where you may build, and hatching was busiest. |
| A space farms may not use shaded, or a mark for it | Dropped: a second kind of mark, and the border is hidden at the zoom where farms are placed. |
| A grey border for unclaimed towns | Dropped: "Don't mark borders for unclaimed towns". |
| A very thick line, then two thinner ones | "B: thinner still" (1.3 on 2.4). |
| A stronger light tint, even or only along the edge | Dropped for "very light". |
| Tint only on spaces in sight | Dropped. |

Known limit, accepted by the designer: a black player's line is hard to see on unexplored ground.

## Icons of the goods (#504)

The designer, 2026-12-30, on the town panel: "a lot of our language could be simplified if we used icons for certain
concepts (Like resources) instead of full sentences". The ten goods (and the mark of a working line) are original
pictures of 12 by 12 "pixels", drawn for this game as rows of characters in `scripts/ui/good_icons.gd`, with their
colours in `GamePalette.ICON_COLOURS`. No art file and no third-party art. The Supply view shows each with its name, so
it is the key. Final artwork is Milestone 8B.
