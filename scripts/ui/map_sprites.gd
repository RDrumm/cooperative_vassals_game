class_name MapSprites
extends RefCounted
## The pixel pictures on the map (#391): terrain features, deposits, holds, towns, the market, units
## and the goblin raider. All but the deposits, which are drawn here (#395),
## are cut from Toen's Medieval Strategy Sprite Pack (`assets/toen/`, CC BY 4.0,
## changes listed there), simplified, given a player's colours and helmets, and kept once made.

const SHEET: Texture2D = preload("res://assets/toen/tiles.png")
## The side of a tile of the sheet.
const TILE := 16
## The name `features` knows the capital's houses by, and their rows and columns on the sheet.
const CITY := "city"
const CITY_HOUSES: Array[Vector2i] = [
	Vector2i(2, 1),
	Vector2i(2, 2),
	Vector2i(2, 3),
	Vector2i(3, 4),
	Vector2i(3, 2),
	Vector2i(4, 1),
	Vector2i(4, 2),
]
const UNIT_KINDS: Array[String] = ["soldier", "scout", "builder"]
## Each deposit's pixels, told apart by shape: cut blocks, pointed rocks, nuggets, logs and a fish.
const DEPOSIT_ROWS: Dictionary[String, Array] = {
	"stone": [
		"   llll     ",
		"   lmmd     ",
		"   dddd     ",
		"llll  llll  ",
		"lmmd  lmmd  ",
		"lmmd  lmmd  ",
		"dddd  dddd  ",
	],
	"ore": [
		"     r      ",
		"    rmd     ",
		" r  mmd     ",
		"rmd mmd  r  ",
		"mmd mmd rmd ",
		"mmddmmddmmdd",
		"dddddddddddd",
	],
	"gold": [
		"    wy      ",
		"   wyyo     ",
		"   yyoo     ",
		" wy oo wy   ",
		"wyyo  wyyo  ",
		"yyoo  yyoo  ",
		" oo    oo   ",
	],
	"timber": [
		"   bbbbbll  ",
		"   mmmmmcl  ",
		"   ddddddd  ",
		"bbbbbllbbbll",
		"mmmmmclmmmcl",
		"dddddddddddd",
	],
	"fish": [
		"    mm    m ",
		"  mllllm mm ",
		" mlllllmmm  ",
		"mklllllllm  ",
		" llllllddm  ",
		"  dllldd dm ",
		"    dd    d ",
	],
}


## A building's hut, a site's frame with a flag, and a farm's sheaves (#506).
const HUT_ROWS: Array[String] = [
	"    cc    ",
	"   cbbc   ",
	"  cbbbbc  ",
	" cbbbbbbc ",
	"aaaaaaaaaa",
	" wwwwwwww ",
	" wkkwwkkw ",
	" wwwwwwww ",
	" wwwddwww ",
	" wwwddwww ",
	"dddddddddd",
]
const FRAME_ROWS: Array[String] = [
	"w         ",
	"wcbb      ",
	"wbbbb     ",
	"wbb       ",
	"wwwwwwwwww",
	"d d    d d",
	"d  d  d  d",
	"d   dd   d",
	"d  d  d  d",
	"d d    d d",
	"wwwwwwwwww",
]
const FARM_ROWS: Array[String] = [
	" y  y  y  ",
	"yyyyyyyyy ",
	" y  y  y  ",
	" o  o  o  ",
	" o  o  o  ",
	"ooooooooo ",
]


## A picture and the pixel of it that lies on the point it is drawn at.
class Picture:
	extends RefCounted
	var texture: Texture2D
	var anchor: Vector2
	var _solid := BitMap.new()

	func _init(image: Image, p_anchor: Vector2) -> void:
		_solid.create_from_image_alpha(image)
		image.generate_mipmaps()
		texture = ImageTexture.create_from_image(image)
		anchor = p_anchor

	## Whether the picture, drawn as `paint` does, has something at `offset` from where it stands.
	func covers(offset: Vector2, pixel: float) -> bool:
		var spot := Vector2i((offset / pixel + anchor).floor())
		var inside := Rect2i(Vector2i.ZERO, _solid.get_size()).has_point(spot)
		return inside and _solid.get_bitv(spot)

	## Draws it at the pixel `at`, `pixel` screen pixels to a pixel of the picture.
	func paint(on: CanvasItem, at: Vector2, pixel: float, fogged: bool = false) -> void:
		var tint := GamePalette.shade(Color.WHITE, fogged)
		var rect := Rect2(at - anchor * pixel, texture.get_size() * pixel)
		on.draw_texture_rect(texture, rect, false, tint)


static var _made: Dictionary[String, Picture] = { }
static var _sheet: Image


## The pictures scattered over a terrain; empty for one that has none.
static func features(terrain: String) -> Array[Picture]:
	var found: Array[Picture] = []
	match terrain:
		"open":
			found.append(_feature("bush", 4, 7))
		"forest":
			found.append(_feature("pine", 1, 5))
			found.append(_feature("pines", 1, 6))
		CITY:
			for tile: Vector2i in CITY_HOUSES:
				var name := "city %d %d" % [tile.x, tile.y]
				var roofs := _roof_color.bind(GamePalette.CAPITAL_ROOF)
				found.append(_feature(name, tile.x, tile.y, roofs))
		"mountains":
			for column: int in [4, 5, 6]:
				found.append(_feature("peak%d" % column, 2, column))
		"hills":
			found.append(_feature("hill", 2, 7, _hill_color))
			found.append(_feature("hill turned", 2, 7, _hill_color, true))
	return found


## A deposit of a kind; a kind the client does not know is drawn as stone.
static func deposit(kind: String) -> Picture:
	var known := kind if DEPOSIT_ROWS.has(kind) else "stone"
	return _picture("deposit " + known, _make_deposit.bind(known))


static func market() -> Picture:
	return _picture("market", func() -> Picture: return Picture.new(_cut(8, 1, 2), Vector2(16, 17)))


## A hold with the roofs of the player in `seat`.
static func hold(seat: int) -> Picture:
	var shades := GamePalette.player(seat)
	return _picture(
		"hold %d" % _colour_index(seat),
		func() -> Picture:
			return Picture.new(_cut(8, 5, 2, _stone_color.bind(shades)), Vector2(16, 17)),
	)


## A town with the roofs and flag of the player in `seat`; grey roofs and no flag when unclaimed.
static func town(seat: int) -> Picture:
	var claimed := seat != GameView.UNCLAIMED
	var name := "town %d" % (_colour_index(seat) if claimed else -1)
	return _picture(name, _make_town.bind(seat))


## A unit in the colours of the player in `seat`; a kind the client does not know is drawn as a
## Soldier (its label says what it is).
static func unit(kind: String, seat: int) -> Picture:
	var known := kind if UNIT_KINDS.has(kind) else UNIT_KINDS[0]
	return _picture("%s %d" % [known, _colour_index(seat)], _make_unit.bind(known, seat))


## A finished resource building (#506), a hut with a roof in the colours of the player in `seat`
## beside what it makes; a site is a wooden frame with that player's flag beside the same.
static func building(kind: String, seat: int, built: bool) -> Picture:
	var name := "building %s %d %s" % [kind, _colour_index(seat), built]
	return _picture(name, _make_building.bind(kind, seat, built))


## A Wagon: a crate on two wheels under a cover in the colours of the player in `seat`.
static func wagon(seat: int) -> Picture:
	return _picture("wagon %d" % _colour_index(seat), _make_wagon.bind(seat))


static func raider() -> Picture:
	return _picture("raider", _make_raider)


static func _colour_index(seat: int) -> int:
	return posmod(seat, GamePalette.PLAYERS.size())


static func _picture(name: String, make: Callable) -> Picture:
	if not _made.has(name):
		_made[name] = make.call()
	return _made[name]


static func _feature(
		name: String,
		row: int,
		column: int,
		recolour: Callable = Callable(),
		turned: bool = false,
) -> Picture:
	var make := func() -> Picture:
		var image := _cut(row, column, 1, recolour)
		if turned:
			image.flip_x()
		return Picture.new(image, Vector2(8, 13))
	return _picture(name, make)


## `tiles` by `tiles` tiles of the sheet from `row` and `column` (counted from 1), every solid pixel
## passed through `recolour(color, x, y)`.
static func _cut(row: int, column: int, tiles: int, recolour: Callable = Callable()) -> Image:
	if _sheet == null:
		_sheet = SHEET.get_image()
		_sheet.convert(Image.FORMAT_RGBA8)
	var from := Vector2i(column - 1, row - 1) * TILE
	var image := _sheet.get_region(Rect2i(from, Vector2i.ONE * TILE * tiles))
	if not recolour.is_valid():
		return image
	for y in image.get_height():
		for x in image.get_width():
			var color := image.get_pixel(x, y)
			if color.a > 0.0:
				image.set_pixel(x, y, recolour.call(color, x, y) as Color)
	return image


## Brightness from 0 to 255, which the recolouring rules below are written in.
static func _light(color: Color) -> float:
	return (color.r * 0.299 + color.g * 0.587 + color.b * 0.114) * 255.0


static func _shade_for(shades: Array[Color], light: float) -> Color:
	if light < 62.0:
		return shades[0]
	if light < 100.0:
		return shades[1]
	return shades[2] if light < 165.0 else shades[3]


static func _grey(value: float) -> Color:
	return Color8(int(value), int(value), mini(255, int(value) + 6))


static func _is_skin(color: Color) -> bool:
	return (
		color.r8 > 150 and color.r8 < 250 and color.r8 - color.b8 > 45 and color.g8 > 100
	)


static func _is_roof(color: Color) -> bool:
	return color.r8 > 105 and color.r8 > color.g8 * 1.75 and color.r8 > color.b8 * 1.6


static func _hill_color(color: Color, _x: int, _y: int) -> Color:
	var light := _light(color)
	if light < 100.0:
		return GamePalette.HILL[0]
	if light < 115.0:
		return GamePalette.HILL[1]
	return GamePalette.HILL[2] if light < 140.0 else GamePalette.HILL[3]


## The sheet's red roofs in a player's shades, or grey without any.
static func _roof_color(color: Color, _x: int, _y: int, shades: Array[Color]) -> Color:
	if not _is_roof(color):
		return color
	if shades.is_empty():
		return _grey(_light(color) * 0.9 + 45.0)
	return _shade_for(shades, _light(color) * 1.25 + 10.0)


## A hold's sandy walls in the grey of the cobblestone.
static func _stone_color(color: Color, x: int, y: int, shades: Array[Color]) -> Color:
	if _is_roof(color):
		return _roof_color(color, x, y, shades)
	if color.g8 > color.r8 + 8 or color.r8 - color.b8 > 95:
		return color
	return _grey(clampf((_light(color) - 150.0) * 1.35 + 142.0, 24.0, 226.0))


static func _make_town(seat: int) -> Picture:
	var claimed := seat != GameView.UNCLAIMED
	var shades: Array[Color] = []
	if claimed:
		shades = GamePalette.player(seat)
	var image := Image.create_empty(36, 40, false, Image.FORMAT_RGBA8)
	var house := Rect2i(0, 0, TILE, TILE)
	var houses: Dictionary[Vector2i, Vector2i] = {
		Vector2i(3, 4): Vector2i(3, 4),
		Vector2i(2, 3): Vector2i(17, 7),
		Vector2i(4, 1): Vector2i(5, 17),
		Vector2i(2, 2): Vector2i(19, 19),
	}
	for tile in houses:
		var cut := _cut(tile.x, tile.y, 1, _roof_color.bind(shades))
		image.blend_rect(cut, house, houses[tile])
	if claimed:
		image.fill_rect(Rect2i(18, 1, 1, 12), GamePalette.FLAG_POLE)
		image.fill_rect(Rect2i(18, 1, 8, 6), GamePalette.FLAG_POLE)
		image.fill_rect(Rect2i(19, 2, 6, 4), shades[2])
		image.fill_rect(Rect2i(19, 2, 6, 1), shades[3])
	return Picture.new(image, Vector2(18, 20))


static func _make_unit(kind: String, seat: int) -> Picture:
	var shades := GamePalette.player(seat)
	var image: Image
	var steel := GamePalette.STEEL.duplicate()
	steel["a"] = shades[0]
	steel["b"] = shades[1]
	steel["c"] = shades[2]
	match kind:
		"scout":
			image = _cut(17, 1, 1, _scout_color.bind(shades))
			var scarf: Array[String] = ["kkkkkkkk", "kkkkkkkk", " tssss  ", "abssstb ", " abbccb "]
			_stamp(image, scarf, Vector2i(3, 4), steel)
		"builder":
			image = _cut(36, 3, 1, _builder_color.bind(shades))
			var hat: Array[String] = [
				"___mllm___  ",
				"__dmmllwm___",
				"__dmmlllm___",
				"_dmmmllllml ",
				"ddddmmmmmmdd",
				"  kkkkkkkk  ",
				"  kkkkkkkk  ",
			]
			_stamp(image, hat, Vector2i(2, 0), steel)
		_:
			image = _cut(17, 2, 1, _soldier_color.bind(shades))
			var helmet: Array[String] = [
				"  bbc  ",
				" mmllm ",
				"dmmlwlm",
				"dmmlwlm",
				"dkkkkkk",
				"dmmklkm",
				" dmklkm",
			]
			_stamp(image, helmet, Vector2i(4, 1), steel)
	return Picture.new(_outlined(image), Vector2(9, 9))


static func _make_deposit(kind: String) -> Picture:
	var shades: Dictionary[String, Dictionary] = {
		"stone": GamePalette.STEEL,
		"ore": GamePalette.ORE,
		"gold": GamePalette.GOLD,
		"timber": GamePalette.TIMBER,
		"fish": GamePalette.FISH,
	}
	var colors: Dictionary[String, Color] = shades[kind]
	var rows: Array[String] = []
	rows.assign(DEPOSIT_ROWS[kind])
	var image := Image.create_empty(rows[0].length(), rows.size(), false, Image.FORMAT_RGBA8)
	_stamp(image, rows, Vector2i.ZERO, colors)
	# Its middle lies a little below the hex's, under the hex's number.
	return Picture.new(_outlined(image), Vector2(7, 3))


static func _make_wagon(seat: int) -> Picture:
	var shades := GamePalette.player(seat)
	var colors: Dictionary[String, Color] = {
		"a": shades[1],
		"b": shades[2],
		"c": shades[3],
		"k": GamePalette.OUTLINE,
		"w": GamePalette.IRON["m"],
	}
	var image := Image.create_empty(16, 16, false, Image.FORMAT_RGBA8)
	image.blend_rect(_cut(6, 7, 1), Rect2i(0, 0, TILE, TILE), Vector2i(0, -1))
	var cover: Array[String] = [
		"   cccccc   ",
		" ccbbbbbbbb ",
		"cbbbbbbbbbba",
		"abbbbbbbbbaa",
	]
	_stamp(image, cover, Vector2i(2, 1), colors)
	var wheel: Array[String] = [
		" kk ",
		"kwwk",
		"kwwk",
		" kk ",
	]
	_stamp(image, wheel, Vector2i(2, 11), colors)
	_stamp(image, wheel, Vector2i(10, 11), colors)
	return Picture.new(_outlined(image), Vector2(9, 9))


## Which deposit's pixels say what a building makes; a farm has `FARM_ROWS`.
static func _make_building(kind: String, seat: int, built: bool) -> Picture:
	var shades := GamePalette.player(seat)
	var colors: Dictionary[String, Color] = {
		"a": shades[1],
		"b": shades[2],
		"c": shades[3],
		"k": GamePalette.OUTLINE,
		"w": GamePalette.TIMBER["m"],
		"d": GamePalette.TIMBER["d"],
	}
	var image := Image.create_empty(24, 14, false, Image.FORMAT_RGBA8)
	_stamp(image, HUT_ROWS if built else FRAME_ROWS, Vector2i(0, 1), colors)
	var mark: String = BuildingState.MARK_KINDS.find_key(kind) if kind != "farm" else ""
	if mark.is_empty():
		_stamp(image, FARM_ROWS, Vector2i(12, 4), GamePalette.GOLD)
	else:
		var goods := _make_deposit(mark).texture.get_image()
		goods.clear_mipmaps()
		goods.convert(Image.FORMAT_RGBA8)
		image.blend_rect(goods, Rect2i(Vector2i.ZERO, goods.get_size()), Vector2i(10, 4))
	return Picture.new(_outlined(image), Vector2(13, 8))


static func _make_raider() -> Picture:
	var image := _cut(36, 1, 1, _goblin_color)
	var ear := GamePalette.GOBLIN[2]
	var ear_shadow := GamePalette.GOBLIN[1]
	image.fill_rect(Rect2i(1, 5, 3, 2), ear)
	image.fill_rect(Rect2i(2, 7, 2, 1), ear_shadow)
	image.fill_rect(Rect2i(12, 5, 3, 2), ear)
	image.fill_rect(Rect2i(12, 7, 2, 1), ear_shadow)
	image.fill_rect(Rect2i(14, 8, 1, 7), GamePalette.AXE[0])
	image.fill_rect(Rect2i(13, 8, 3, 3), GamePalette.AXE[1])
	image.fill_rect(Rect2i(13, 8, 2, 1), GamePalette.AXE[2])
	var cap: Array[String] = [
		"  mml   ",
		" dmmlml ",
		" dmmlmm ",
		" dmmmlm ",
		"ddkkmkkd",
		"  kkmkkk",
	]
	_stamp(image, cap, Vector2i(3, 1), GamePalette.IRON)
	return Picture.new(_outlined(image), Vector2(9, 9))


static func _soldier_color(color: Color, x: int, y: int, shades: Array[Color]) -> Color:
	var light := _light(color)
	if x >= 11 and color.b8 > 150 and color.b8 > color.r8 + 20:
		return shades[2]
	if x >= 12:
		return color
	var skin := _is_skin(color)
	if y < 7 and not skin:
		return color if y > 3 and light < 62.0 and x > 6 else _hood(light)
	if y == 7 or (y < 9 and not skin and x < 6):
		return color if skin else GamePalette.HOOD[1]
	if y >= 8 and y < 13:
		return shades[1] if x > 9 or (y > 8 and x < 5) else shades[2]
	return shades[0] if y == 13 and x < 11 else color


static func _scout_color(color: Color, x: int, y: int, shades: Array[Color]) -> Color:
	if x >= 12:
		return color
	var skin := _is_skin(color)
	if y < 5 and not skin and color.b8 <= 150:
		return shades[1] if y == 4 else shades[2]
	if y >= 8 and y < 14 and not (skin and y < 9):
		if x < 4:
			return shades[0]
		return shades[1] if x > 9 else shades[2]
	return color


static func _builder_color(color: Color, x: int, y: int, shades: Array[Color]) -> Color:
	if x >= 13 or y < 9 or y >= 14:
		return color
	if _is_skin(color) and color.r8 - color.b8 >= 60:
		return color
	if x < 5 and _light(color) < 110.0:
		return GamePalette.AXE[0]
	return shades[1] if x < 7 else shades[2]


static func _goblin_color(color: Color, _x: int, y: int) -> Color:
	var light := _light(color)
	if y < 9 or _is_skin(color):
		if light < 75.0:
			return GamePalette.GOBLIN[0]
		return GamePalette.GOBLIN[1] if light < 150.0 else GamePalette.GOBLIN[2]
	if y < 14:
		return GamePalette.ENEMY_DARK if light < 70.0 else GamePalette.ENEMY
	return GamePalette.GOBLIN_BOOTS


static func _hood(light: float) -> Color:
	return GamePalette.HOOD[0] if light < 75.0 else GamePalette.HOOD[1]


## Draws `rows` over the image from `at`: a letter is a colour of `colors`, "_" clears the pixel and
## a space leaves it.
static func _stamp(
		image: Image,
		rows: Array[String],
		at: Vector2i,
		colors: Dictionary[String, Color],
) -> void:
	for y in rows.size():
		for x in rows[y].length():
			var letter := rows[y][x]
			if letter == "_":
				image.set_pixel(at.x + x, at.y + y, GamePalette.CLEAR)
			elif colors.has(letter):
				image.set_pixel(at.x + x, at.y + y, colors[letter])


## The image with a dark line around it, two pixels wider and taller.
static func _outlined(image: Image) -> Image:
	var wide := Image.create_empty(
		image.get_width() + 2, image.get_height() + 2, false, Image.FORMAT_RGBA8
	)
	for y in image.get_height():
		for x in image.get_width():
			if image.get_pixel(x, y).a <= 0.0:
				continue
			for side: Vector2i in [Vector2i.UP, Vector2i.DOWN, Vector2i.LEFT, Vector2i.RIGHT]:
				wide.set_pixelv(Vector2i(x + 1, y + 1) + side, GamePalette.OUTLINE)
	wide.blend_rect(image, Rect2i(Vector2i.ZERO, image.get_size()), Vector2i.ONE)
	return wide
