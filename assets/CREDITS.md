# Credits for the art in this folder

Every file here is listed with its author, source, licence and what was changed
(`tests/unit/test_style_rules.gd` checks that none is missing). The font of the game is Open Sans, which is part of the
Godot engine (SIL Open Font License 1.1), so no font file is kept here.

## Toen's Medieval Strategy Sprite Pack

- Files: `toen/tiles.png`, `toen/LICENSE.txt` (the licence text that came with the pack)
- Author: Andre Mari Coppola
- Source: <http://toen.itch.io/toens-medieval-strategy>
- Licence: Creative Commons Attribution 4.0 International, <https://creativecommons.org/licenses/by/4.0>
- Changes: `tiles.png` is the pack's own file, unchanged. When the game starts it cuts pictures out of it and changes
  them (`scripts/ui/map_sprites.gd`): player colours on clothes, roofs and flags, helmets drawn over the faces, grey
  walls on the hold, orange-brown hills, a dark outline around units, and red clothes, ears and an axe on the goblin.

## Pictures drawn in code

The icons of the goods (`scripts/ui/good_icons.gd`, #504) are original work made for this game; no file of this folder
holds them.
