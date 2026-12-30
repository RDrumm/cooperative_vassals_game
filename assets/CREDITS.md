# Credits for the art in this folder

Every file here is listed with its author, source, licence and what was changed
(`tests/unit/test_style_rules.gd` checks that none is missing). The game's Credits screen shows each
`##` entry as written here, up to its `###` heading. The font of the game is Open Sans, which is part of the
Godot engine (SIL Open Font License 1.1), so no font file is kept here.

## Toen's Medieval Strategy Sprite Pack

- Author: Andre Mari Coppola
- Source: <http://toen.itch.io/toens-medieval-strategy>
- Licence: Creative Commons Attribution 4.0 International, <https://creativecommons.org/licenses/by/4.0>
- Changes: the game cuts pictures out of the pack and changes them: player colours on clothes, roofs and flags,
  helmets drawn over the faces, grey walls on the hold, orange-brown hills, a dark outline around units, and red
  clothes, ears and an axe on the goblin.

### For developers (not shown in the game)

- Files: `toen/tiles.png`, `toen/LICENSE.txt` (the licence text that came with the pack)
- `tiles.png` is the pack's own file, unchanged. `scripts/ui/map_sprites.gd` makes the changes when the game starts.

## Icons of the goods

- Original work, drawn for this game.

### For developers (not shown in the game)

- `scripts/ui/good_icons.gd` (#504) draws them; no file of this folder holds them.
