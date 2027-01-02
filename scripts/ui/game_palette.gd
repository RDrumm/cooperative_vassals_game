class_name GamePalette
extends RefCounted
## Every colour the game draws with (#391): the player colours, the menus in each of them and the
## map. No other script in `scripts/ui/` holds a colour of its own (`test_style_rules.gd` checks).
## The choices and why they were made are in `docs/style.md`. Red belongs to the enemies and to
## danger, so no player is red.


## The colours of a set of menus: a player's, or the stone ones of a screen that has no player.
class Menu:
	extends RefCounted
	var bar: Color
	var page: Color
	var panel: Color
	var rim: Color
	var ink: Color
	var text: Color
	## The main button of a row, and a button that is switched on.
	var main: Color
	var main_text: Color

	func _init(parts: Array) -> void:
		bar = Color(str(parts[0]))
		page = Color(str(parts[1]))
		panel = Color(str(parts[2]))
		rim = Color(str(parts[3]))
		ink = Color(str(parts[4]))
		text = Color(str(parts[5]))
		main = Color(str(parts[6]))
		main_text = Color(str(parts[7]))


## The colours of the goods' pictures (`GoodIcons`), by the character that stands for each.
const ICON_COLOURS: Dictionary[String, Color] = {
	"k": Color("2a1f1a"),
	"i": Color("0f0b09"),
	"y": Color("d9a522"),
	"Y": Color("f7d65a"),
	"g": Color("4f8a3c"),
	"b": Color("4f86c6"),
	"w": Color("e8e6dc"),
	"t": Color("8a5a33"),
	"T": Color("c08a4a"),
	"o": Color("e0b274"),
	"s": Color("a9a9a4"),
	"S": Color("75756f"),
	"d": Color("5b5560"),
	"m": Color("7f99ad"),
}

const PLAYER_NAMES: Array[String] = [
	"blue",
	"black",
	"yellow",
	"purple",
	"teal",
	"orange",
	"white",
	"pink",
]
## Each player colour from its darkest shade to its lightest, for clothes, roofs and flags.
const PLAYERS: Array[Array] = [
	[Color("16305f"), Color("2456a8"), Color("3f7fe0"), Color("8fc0ff")],
	[Color("15161b"), Color("2b2d35"), Color("4a4d59"), Color("9da1b0")],
	[Color("6b4a00"), Color("b98500"), Color("f2c21c"), Color("fff0a0")],
	[Color("35155c"), Color("6a2fa8"), Color("9b5be0"), Color("d5b0ff")],
	[Color("064a4a"), Color("0c8080"), Color("22bdb4"), Color("9cf0e6")],
	[Color("6b2c00"), Color("b85400"), Color("f58a1f"), Color("ffcb8c")],
	[Color("6d6d78"), Color("b4b4c0"), Color("eeeef4"), Color("ffffff")],
	[Color("5c1140"), Color("a82a78"), Color("ec62b0"), Color("ffbfe2")],
]
## In the order of `Menu`'s parts, a row per player colour.
const PLAYER_MENUS: Array[Array] = [
	["2456a8", "183a75", "16305f", "8fc0ff", "0c1a36", "ffffff", "3f7fe0", "0c1022"],
	["33353e", "22232a", "191a20", "8b8fa0", "08080b", "ffffff", "5d6170", "ffffff"],
	["f2c21c", "d19c0c", "fff0b0", "b98500", "2e2000", "241900", "4a3500", "ffffff"],
	["6a2fa8", "48207a", "35155c", "d5b0ff", "1b0a30", "ffffff", "8445cc", "ffffff"],
	["0a6868", "064a4a", "053c3c", "9cf0e6", "022020", "ffffff", "22bdb4", "1a1408"],
	["9c4600", "6b3000", "582700", "ffcb8c", "2a1200", "ffffff", "f58a1f", "1a1408"],
	["d2d2da", "a9a9b4", "ececf1", "8d8d99", "26262e", "1d1d24", "2f2f3a", "ffffff"],
	["a02672", "6d194d", "5c1140", "ffbfe2", "2c081e", "ffffff", "ec62b0", "1a1408"],
]
const STONE_MENU: Array[String] = [
	"4a4d57",
	"3a3c44",
	"2b2d35",
	"8b8fa0",
	"17181d",
	"f4f1e8",
	"e0b13c",
	"241800",
]
## Ordinary buttons and text boxes look the same in every menu.
const BUTTON := Color("f3f1ec")
const BUTTON_HOVER := Color("ffffff")
const BUTTON_LOW := Color("bdbac0")
const BUTTON_TEXT := Color("1d1e24")
const BUTTON_OFF := Color("6c6c75")
const BUTTON_OFF_TEXT := Color("ffffff")
const FIELD := Color("faf9f6")
const FIELD_HINT := Color("55565e")
const SELECTION := Color("9db8e8")
const WARNING := Color("a81c1c")
const WARNING_TEXT := Color("ffffff")
const NOTICE := Color("804a08")
const CLEAR := Color(0, 0, 0, 0)

## A terrain's middle, light and dark shade. Keep the order of `MapGround.KINDS`.
const GROUND: Dictionary[String, Array] = {
	"open": [Color("79cb4b"), Color("8bd75a"), Color("6cbd42")],
	"forest": [Color("4c9c3a"), Color("55a640"), Color("438c35")],
	"hills": [Color("bf8c4c"), Color("cc9b58"), Color("ad7b40")],
	"mountains": [Color("837a78"), Color("918887"), Color("736a69")],
	"river": [Color("5a9fd6"), Color("a5dcf6"), Color("5a9fd6")],
	"lake": [Color("3f6fb4"), Color("86bdea"), Color("3f6fb4")],
}
## Rough ground's colour beside a hex edge, where its pattern is calmed, and the edge's own colour.
const EDGE_CALM: Dictionary[String, Color] = {
	"forest": Color("3f8c34"),
	"hills": Color("ba8244"),
	"mountains": Color("776e6c"),
}
const EDGE: Dictionary[String, Color] = {
	"forest": Color("0e2c1499"),
	"hills": Color("42240e99"),
	"mountains": Color("22181a99"),
}
## The edge on open ground and water, and where a road crosses it.
const EDGE_PLAIN := Color("1e181452")
const EDGE_CITY := Color("1e181499")
const EDGE_ROAD := Color("1e181429")
const SAND := Color("d6be82")
const FOAM := Color("b0e0f6")
## A road's rim, joints, stones, light stones and dark stones on open ground.
const COBBLE: Array[Color] = [
	Color("5c5658"),
	Color("7e787a"),
	Color("bab5b5"),
	Color("cecac8"),
	Color("a49ea0"),
]
## A road's earth, light and dark spots in rough terrain, and what its sides are tinted with.
const DIRT: Array[Color] = [Color("ead698"), Color("fae8bc"), Color("ceaa76"), Color("967046")]
## A bridge's sides, planks and the gaps between them.
const BRIDGE: Array[Color] = [Color("543622"), Color("966840"), Color("785030")]
## The capital is a city: paved ground, and roofs in a brown that is no player's.
const CAPITAL_GROUND: Array[Color] = [Color("8d847c"), Color("999088"), Color("81786f")]
const CAPITAL_TINT := Color("8d847c")
const CAPITAL_ROOF: Array[Color] = [
	Color("4e3022"),
	Color("734a32"),
	Color("966444"),
	Color("b98560"),
]
const CAPITAL_TINT_AMOUNT := 0.4
## What is around the map, and what the ground outside the vision is darkened with.
const OUTSIDE := Color("26303c")
const FOG := Color("0c0e22")
const FOG_AMOUNT := 0.55
## Orange-brown for the hill picture, from its darkest shade to its lightest.
const HILL: Array[Color] = [Color("7e4e28"), Color("9e6634"), Color("c48848"), Color("e2ac64")]

const INK := Color("17131a")
const OUTLINE := Color("241a1a")
const LINE := Color(0.1, 0.1, 0.12, 0.8)
const SHADOW := Color(0.08, 0.08, 0.08, 0.3)
const TEXT := Color("ffffff")
const TEXT_OUTLINE := Color(0, 0, 0, 0.85)
const QUIET_TEXT := Color("d9d9de")
const DESTINATION := Color("ffffff")
const INTEL := Color("e6e6ee")
const FULL_INTEL := Color("ffe633")
const LOST_BEARER := Color("9e9ea3")
const LETTER := Color("fbf4e2")

## How much of the owner's colour lies over a building range (#521). Black is the darker shade,
## laid on thicker, because black at the others' strength hardly shows.
const RANGE_TINT := 0.13
const BLACK_RANGE_TINT := 0.195
const BLACK_SEAT := 1

## The enemies and what is dangerous.
const ENEMY_DARK := Color("6e1214")
const ENEMY := Color("d62a24")
const FIGHT := Color("ff261a")
const BADGE := Color("ffd91a")
const DAMAGE := Color("ff800d")
const DAMAGE_DARK := Color("1a0d05")
const HEALTH := Color("ff4d40")
const HEALTH_GONE := Color("595961")
const PAUSE := Color("ffffff")
const GRAVE := Color("d1d1db")
const GRAVE_INK := Color("1f1f26")

## Helmets and the goblin raider, by the letters `MapSprites` draws them with.
const STEEL: Dictionary[String, Color] = {
	"d": Color("565a66"),
	"m": Color("8b909d"),
	"l": Color("c3c7d1"),
	"w": Color("eceef3"),
	"k": Color("17131a"),
	"s": Color("dbb776"),
	"t": Color("ac7956"),
}
const IRON: Dictionary[String, Color] = {
	"d": Color("3f3a3c"),
	"m": Color("6b6462"),
	"l": Color("958c86"),
	"k": Color("17131a"),
}
## The rock and rust of an ore deposit, and a gold deposit's nuggets; a stone deposit is `STEEL`.
const ORE: Dictionary[String, Color] = {
	"d": Color("2c2a3a"),
	"m": Color("514d68"),
	"r": Color("c4512c"),
}
const GOLD: Dictionary[String, Color] = {
	"o": Color("a86c00"),
	"y": Color("f2bc18"),
	"w": Color("fff2a8"),
}
## Felled logs: bark from light to dark, and the pale cut ends.
const TIMBER: Dictionary[String, Color] = {
	"b": Color("c98a4b"),
	"m": Color("a8672f"),
	"d": Color("6b3e1c"),
	"l": Color("f3dfae"),
	"c": Color("d9b673"),
}
const FISH: Dictionary[String, Color] = {
	"l": Color("ffb08a"),
	"m": Color("ee7a50"),
	"d": Color("b3452c"),
	"k": Color("17131a"),
}
const HOOD: Array[Color] = [Color("3e3234"), Color("706462")]
const GOBLIN: Array[Color] = [Color("3e6022"), Color("628e32"), Color("86b246")]
const GOBLIN_BOOTS := Color("2c1e1a")
const AXE: Array[Color] = [Color("6b4a2c"), Color("8d8a92"), Color("c9c6cc")]
const FLAG_POLE := Color("2a1c18")


## The four shades of the player in `seat`, darkest first.
static func player(seat: int) -> Array[Color]:
	var shades: Array[Color] = []
	shades.assign(PLAYERS[posmod(seat, PLAYERS.size())])
	return shades


## The colour a player's things are drawn in: route lines, bearers and progress markers.
static func player_color(seat: int) -> Color:
	return player(seat)[2]


## What lies over the spaces of a seat's building range.
static func range_tint(seat: int) -> Color:
	if posmod(seat, PLAYERS.size()) == BLACK_SEAT:
		return Color(player(seat)[1], BLACK_RANGE_TINT)
	return Color(player_color(seat), RANGE_TINT)


## The line around a seat's building range: a black player's is near black.
static func range_line(seat: int) -> Color:
	return player(seat)[0] if posmod(seat, PLAYERS.size()) == BLACK_SEAT else player_color(seat)


## What the line lies on: dark, and for a black player light grey.
static func range_rim(seat: int) -> Color:
	return player(seat)[3] if posmod(seat, PLAYERS.size()) == BLACK_SEAT else INK


static func menu_of(seat: int) -> Menu:
	return Menu.new(PLAYER_MENUS[posmod(seat, PLAYER_MENUS.size())])


## The menus of the screens outside a game.
static func stone_menu() -> Menu:
	return Menu.new(STONE_MENU)


## A terrain's three shades (open ground's for one the client does not know): paved in the capital,
## except for rivers.
static func ground(terrain: String, in_capital: bool) -> Array[Color]:
	var shades: Array[Color] = []
	shades.assign(GROUND.get(terrain, GROUND["open"]))
	if not in_capital or terrain == "river":
		return shades
	if shades == GROUND["open"]:
		return CAPITAL_GROUND.duplicate()
	for index in shades.size():
		shades[index] = shades[index].lerp(CAPITAL_TINT, CAPITAL_TINT_AMOUNT)
	return shades


## A colour as it looks outside the viewer's vision: darkened the way the ground under it is.
static func shade(color: Color, fogged: bool) -> Color:
	return color.lerp(Color(FOG, color.a), FOG_AMOUNT) if fogged else color
