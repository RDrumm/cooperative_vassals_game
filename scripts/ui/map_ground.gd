class_name MapGround
extends Node2D
## The ground of the map in the pixel style (#391): terrain, trees and hills, roads, hex edges and
## fog. All of it is painted once into a picture with one pixel per pixel of art
## (`map_ground.gdshader` and `MapSprites`), which is then shown at the camera's zoom, so panning
## and zooming paint nothing again. It is repainted when the terrain, capital, places, vision or
## roads change.

const SHADER := preload("res://scripts/ui/map_ground.gdshader")
## In the order the shader counts them, from 1. Water comes last.
const KINDS: Array[String] = ["open", "forest", "hills", "mountains", "river", "lake"]
const FIRST_WATER := 4
const IN_CAPITAL := 8
const FOGGED := 16
## The art pixels from a hex's centre to its right neighbour's, and from a row to the next.
const HEX_WIDTH := 32
const ROW_STEP := 28
## Art pixels to a unit of `MapLayout`, whose hexes are not quite as wide for their height.
const PER_UNIT := Vector2(HEX_WIDTH / 1.7320508075688772, ROW_STEP / 1.5)
const BORDER := Vector2i(24, 28)
## How far around the map its background is drawn, in art pixels.
const OUTSIDE_REACH := 20000.0
## How features are scattered: the steps between them across and down, the share of places that get
## one and how far they keep from a road, in art pixels.
const SCATTER: Dictionary[String, Array] = {
	"open": [22, 17, 0.13, 10.0],
	"forest": [10, 7, 1.0, 7.0],
	"hills": [13, 9, 0.92, 8.0],
	"mountains": [13, 9, 1.0, 9.0],
}
## Where a road would leave a scattered hex half empty, and in the capital, features are packed
## instead: as many as fit, this far apart and with their middle this far from a road's.
const PACKED: Dictionary[String, Array] = {
	"mountains": [Vector2(9, 7), 9.0],
	MapSprites.CITY: [Vector2(9, 7), 8.0],
}

## How often the ground was painted, for the tests.
var paintings: int = 0
var roads := MapRoads.new()
## A texel per hex, as the shader reads it.
var cells: Image = null
## Every feature as its picture and the art pixel it stands on, from the top down.
var features: Array[Array] = []

var _key: Array = []
var _scatter_key: Array = []
var _first := Vector2i.ZERO
var _origin := Vector2i.ZERO
var _viewport: SubViewport
var _materials: Array[ShaderMaterial] = []
var _layers: Array[Node2D] = []


func _init() -> void:
	show_behind_parent = true
	_viewport = SubViewport.new()
	_viewport.disable_3d = true
	_viewport.transparent_bg = true
	_viewport.canvas_item_default_texture_filter = (
		Viewport.DEFAULT_CANVAS_ITEM_TEXTURE_FILTER_NEAREST
	)
	_viewport.render_target_update_mode = SubViewport.UPDATE_DISABLED
	add_child(_viewport)
	for over: bool in [false, true]:
		var material_for := ShaderMaterial.new()
		material_for.shader = SHADER
		material_for.set_shader_parameter("over", over)
		_set_colors(material_for)
		_materials.append(material_for)
	for index in 3:
		var layer := Node2D.new()
		_viewport.add_child(layer)
		_layers.append(layer)
	_layers[0].material = _materials[0]
	_layers[0].draw.connect(_fill.bind(_layers[0]))
	_layers[1].draw.connect(_draw_features)
	_layers[2].material = _materials[1]
	_layers[2].draw.connect(_fill.bind(_layers[2]))


## The art pixel of a hex's centre, measured from hex (0, 0)'s.
static func art_center(hex: Vector2i) -> Vector2i:
	return Vector2i(HEX_WIDTH * hex.x + HEX_WIDTH / 2 * hex.y, ROW_STEP * hex.y)


## How many screen pixels an art pixel gets at a hex size.
static func art_pixel(hex_size: float) -> float:
	return hex_size / PER_UNIT.x


## Shows the ground of `view`, which is not painted again when nothing on it changed.
func show_view(view: GameView) -> void:
	var key: Array = []
	if view != null:
		roads = MapRoads.new(view)
		key = [
			view.spaces.hash(),
			hash(view.terrain),
			view.capital.hash(),
			view.vision.hash(),
			hash(roads.sides),
			view.market,
			hash(view.holds),
			hash(view.towns.keys()),
		]
	if key == _key:
		return
	_key = key
	_paint(view)


## Places the picture for the camera's zoom and position.
func follow(camera: MapCamera) -> void:
	var pixel := Vector2(camera.hex_size, camera.hex_size) / PER_UNIT
	transform = Transform2D(0.0, pixel, 0.0, camera.to_screen(Vector2.ZERO) - Vector2(_origin) * pixel)
	# Below its own size the picture is averaged, so that thin lines do not flicker.
	var small := pixel.x < 1.0
	texture_filter = TEXTURE_FILTER_LINEAR if small else TEXTURE_FILTER_NEAREST


## Whether the ground shows `space` darkened, as outside the vision.
func is_fogged(space: String) -> bool:
	return _code(MapLayout.hex_of(space)) & FOGGED != 0


## The terrain shown in `space`, or "" where there is no hex.
func terrain_of(space: String) -> String:
	var kind := _code(MapLayout.hex_of(space)) & 7
	return "" if kind == 0 else KINDS[kind - 1]


func _code(hex: Vector2i) -> int:
	var at := hex - _first
	if cells == null or not Rect2i(Vector2i.ZERO, cells.get_size()).has_point(at):
		return 0
	return cells.get_pixelv(at).r8


func _draw() -> void:
	if cells != null:
		# Far past any screen's edge; the map view clips it.
		var around := Rect2(Vector2.ZERO, _viewport.size).grow(OUTSIDE_REACH)
		draw_rect(around, GamePalette.OUTSIDE)
		draw_texture(_viewport.get_texture(), Vector2.ZERO)


func _paint(view: GameView) -> void:
	paintings += 1
	cells = null
	var hexes: Dictionary[Vector2i, String] = { }
	if view != null:
		for space in view.spaces:
			if MapLayout.has_space(space):
				hexes[MapLayout.hex_of(space)] = space
	queue_redraw()
	if hexes.is_empty():
		features = []
		return
	_measure(hexes)
	_fill_cells(view, hexes)
	# Trees and hills stand where they stood when only the vision or a road's condition changed.
	var ways: Array = []
	for hex: Vector2i in roads.sides:
		ways.append([hex, roads.ways_out(hex)])
	var scatter_key := _key.slice(0, 2) + _key.slice(5) + [hash(ways)]
	if scatter_key != _scatter_key:
		_scatter_key = scatter_key
		_scatter(view, hexes)
	for material_for in _materials:
		material_for.set_shader_parameter("cells", ImageTexture.create_from_image(cells))
		material_for.set_shader_parameter("first_hex", _first)
		material_for.set_shader_parameter("hex_count", cells.get_size())
		material_for.set_shader_parameter("origin", Vector2(_origin))
	for layer in _layers:
		layer.queue_redraw()
	_viewport.render_target_update_mode = SubViewport.UPDATE_ONCE


## Works out the picture's size, where hex (0, 0) is on it and the first hex of `cells`.
func _measure(hexes: Dictionary[Vector2i, String]) -> void:
	var low := Vector2i(1 << 30, 1 << 30)
	var high := -low
	var last := -low
	_first = low
	for hex in hexes:
		low = low.min(art_center(hex))
		high = high.max(art_center(hex))
		_first = _first.min(hex)
		last = last.max(hex)
	_origin = BORDER - low
	_viewport.size = high - low + BORDER * 2
	var count := last - _first + Vector2i.ONE
	cells = Image.create_empty(count.x, count.y, false, Image.FORMAT_RGBA8)


func _fill_cells(view: GameView, hexes: Dictionary[Vector2i, String]) -> void:
	var capital: Dictionary[String, bool] = { }
	for space in view.capital:
		capital[space] = true
	var seen: Dictionary[String, bool] = { }
	for space in view.vision:
		seen[space] = true
	for hex in hexes:
		var space := hexes[hex]
		var code := maxi(KINDS.find(view.terrain.get(space, KINDS[0])), 0) + 1
		code += IN_CAPITAL if capital.has(space) else 0
		code += 0 if seen.has(space) else FOGGED
		var built := 0
		var worn := 0
		var damaged := 0
		if roads.sides.has(hex):
			for index in roads.sides[hex].size():
				var road := roads.sides[hex][index]
				built |= int(road != MapRoads.Road.NONE) << index
				worn |= int(road == MapRoads.Road.WORN) << index
				damaged |= int(road == MapRoads.Road.DAMAGED) << index
		cells.set_pixelv(hex - _first, Color8(code, built, worn, damaged))


## Puts trees, hills, peaks and bushes on their terrain, clear of roads, water and places. The same
## map always gets the same ones.
func _scatter(view: GameView, hexes: Dictionary[Vector2i, String]) -> void:
	features = []
	var places: Dictionary[String, bool] = { view.market: true }
	for space: String in view.holds.values() + view.towns.keys():
		places[space] = true
	var pictures: Dictionary[String, Array] = { }
	for terrain: String in SCATTER.keys() + PACKED.keys():
		pictures[terrain] = MapSprites.features(terrain)
	for hex in hexes:
		var terrain: String = view.terrain.get(hexes[hex], KINDS[0])
		if not SCATTER.has(terrain) or places.has(hexes[hex]):
			continue
		if terrain == KINDS[0] and view.capital.has(hexes[hex]):
			terrain = MapSprites.CITY
		if terrain == MapSprites.CITY or (PACKED.has(terrain) and roads.sides.has(hex)):
			_pack_hex(hex, terrain, pictures[terrain], _shores(view, hex))
		else:
			_scatter_hex(hex, terrain, pictures[terrain], _shores(view, hex))
	features.sort_custom(_stands_higher)


static func _stands_higher(a: Array, b: Array) -> bool:
	return (a[1] as Vector2i).y < (b[1] as Vector2i).y


func _scatter_hex(hex: Vector2i, terrain: String, pictures: Array, shores: Array[Vector2]) -> void:
	var rule := SCATTER[terrain]
	var across: int = rule[0]
	var down: int = rule[1]
	var share: float = rule[2]
	var clear: float = rule[3]
	var center := art_center(hex) + _origin
	for row in range((center.y - 19) / down, (center.y + 19) / down + 1):
		for column in range((center.x - 17) / across, (center.x + 17) / across + 1):
			var random := RandomNumberGenerator.new()
			random.seed = hash(Vector3i(column, row, across))
			var at := Vector2i(column * across + (row % 2) * across / 2, row * down)
			at += Vector2i(random.randi_range(-2, 2), random.randi_range(-1, 1))
			var from := Vector2(at - center)
			if MapLayout.hex_at(from / PER_UNIT) != Vector2i.ZERO or random.randf() > share:
				continue
			if not _is_blocked(hex, from, clear, shores):
				var picture: MapSprites.Picture = pictures[random.randi_range(0, pictures.size() - 1)]
				features.append([picture, at + Vector2i(0, 3)])


## Fills a hex with as many features as fit beside its roads, from the back to the front.
func _pack_hex(hex: Vector2i, terrain: String, pictures: Array, shores: Array[Vector2]) -> void:
	var apart: Vector2 = PACKED[terrain][0]
	var clear: float = PACKED[terrain][1]
	var random := RandomNumberGenerator.new()
	random.seed = hash(hex)
	var placed: Array[Vector2] = []
	for y in range(-18, 19):
		for x in range(-16, 17):
			var from := Vector2(x, y)
			if MapLayout.hex_at(from / PER_UNIT) != Vector2i.ZERO:
				continue
			var is_near := func(other: Vector2) -> bool:
				return ((other - from) / apart).length() < 1.0
			# A picture's middle is above the point it stands on.
			var middle := from + Vector2(0, -4)
			if placed.any(is_near) or _is_blocked(hex, middle, clear, shores):
				continue
			placed.append(from)
			var at := art_center(hex) + _origin + Vector2i(x, y + 3)
			features.append([pictures[random.randi_range(0, pictures.size() - 1)], at])


## Whether a feature with its middle at `from` (art pixels from the hex's centre) would stand closer
## than `clear` to the middle of a road, or in the water.
func _is_blocked(hex: Vector2i, from: Vector2, clear: float, shores: Array[Vector2]) -> bool:
	for way in roads.ways_out(hex):
		var near := Geometry2D.get_closest_point_to_segment(from, Vector2.ZERO, way * PER_UNIT)
		if near.distance_to(from) < clear:
			return true
	for shore in shores:
		# Closer than seven pixels to the side it shares with the water.
		if from.dot(shore.normalized()) > shore.length() / 2.0 - 7.0:
			return true
	return false


## The ways from a hex's centre to those of its neighbours that are water, in art pixels.
static func _shores(view: GameView, hex: Vector2i) -> Array[Vector2]:
	var found: Array[Vector2] = []
	for step in RouteFinder.DIRECTIONS:
		var terrain: String = view.terrain.get(MapLayout.space_of_hex(hex + step), "")
		if KINDS.find(terrain) >= FIRST_WATER:
			found.append(Vector2(art_center(step)))
	return found


func _fill(layer: Node2D) -> void:
	layer.draw_rect(Rect2(Vector2.ZERO, _viewport.size), Color.WHITE)


func _draw_features() -> void:
	for feature in features:
		var picture: MapSprites.Picture = feature[0]
		var at: Vector2i = feature[1]
		_layers[1].draw_texture(picture.texture, Vector2(at) - picture.anchor)


static func _set_colors(target: ShaderMaterial) -> void:
	var grounds := PackedColorArray()
	var edges := PackedColorArray()
	var calm := PackedColorArray()
	for kind in KINDS:
		grounds.append_array(PackedColorArray(GamePalette.ground(kind, false)))
		grounds.append_array(PackedColorArray(GamePalette.ground(kind, true)))
		edges.append(GamePalette.EDGE.get(kind, GamePalette.CLEAR) as Color)
		calm.append(GamePalette.EDGE_CALM.get(kind, GamePalette.CLEAR) as Color)
	var steps := PackedVector2Array()
	for step in RouteFinder.DIRECTIONS:
		steps.append(Vector2(art_center(step)))
	target.set_shader_parameter("steps", steps)
	target.set_shader_parameter("ground", grounds)
	target.set_shader_parameter("edge", edges)
	target.set_shader_parameter("edge_calm", calm)
	target.set_shader_parameter("edge_plain", GamePalette.EDGE_PLAIN)
	target.set_shader_parameter("edge_city", GamePalette.EDGE_CITY)
	target.set_shader_parameter("edge_road", GamePalette.EDGE_ROAD)
	target.set_shader_parameter("sand", GamePalette.SAND)
	target.set_shader_parameter("foam", GamePalette.FOAM)
	target.set_shader_parameter("cobble", PackedColorArray(GamePalette.COBBLE))
	target.set_shader_parameter("dirt", PackedColorArray(GamePalette.DIRT))
	target.set_shader_parameter("bridge", PackedColorArray(GamePalette.BRIDGE))
	target.set_shader_parameter("scorched", GamePalette.DAMAGE_DARK)
	target.set_shader_parameter("fog", Color(GamePalette.FOG, GamePalette.FOG_AMOUNT))
