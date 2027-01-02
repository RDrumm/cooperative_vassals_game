class_name MapBorders
extends Node2D
## Each player's building range on the map (#521): a light tint of every space in it and a thin
## line around its outer edge, both in the player's colour, which alone says whose it is. Which
## spaces are in it the server says (`GameView.build_areas`). It is a child of `MapView`, so it lies
## over everything the map draws, and is added before the buttons, bars and panels, which lie over
## it. It shows only when zoomed out past the opening view.

## The ranges show from about this many hexes across, counted from the size the map opened at
## (`MapView.OPEN_HEXES_ACROSS`), so the opening view has none at any screen size.
const BORDER_HEXES_ACROSS := 11.0

## The widths are in UI units and do not grow with the zoom. The line lies on a wider rim, and
## its middle this far inside the range's edge, so that two neighbouring players' lines both show.
const LINE_WIDTH := 1.3
const RIM_WIDTH := 2.4
const INSET := 1.3
## The neighbour across each side of a hex, in the order of `MapLayout.unit_corners`: the side from
## corner `i` to the next one faces `ACROSS[i]`.
const ACROSS: Array[Vector2i] = [
	Vector2i(1, -1),
	Vector2i(1, 0),
	Vector2i(0, 1),
	Vector2i(-1, 1),
	Vector2i(-1, 0),
	Vector2i(0, -1),
]


## One closed run of a range's outer edge: its corners at hex size 1, in order, and for each the
## way into the range that moves the line one unit away from both of the corner's sides.
class Loop:
	extends RefCounted
	var points := PackedVector2Array()
	var inward := PackedVector2Array()

	## The line in pixels, `INSET` inside the edge, its first side repeated so the joint closes.
	func screen_points(camera: MapCamera) -> PackedVector2Array:
		var line := PackedVector2Array()
		for index in points.size():
			line.append(camera.to_screen(points[index]) + inward[index] * INSET)
		line.append(line[0])
		line.append(line[1])
		return line


var map: MapView
var _view: GameView = null
var _camera: MapCamera = null
var _areas: Dictionary[int, PackedStringArray] = { }
## Each seat's loops, worked out once per view.
var _loops: Dictionary[int, Array] = { }
var _drawn_for: Array = []


func _init(p_map: MapView = null) -> void:
	map = p_map
	visible = false


func _process(_delta: float) -> void:
	if map == null:
		return
	if map.view != _view:
		show_view(map.view)
	follow(map.camera, shown_at(map.camera))


## Whether the zoom is far enough out from the opening view for the ranges.
static func shown_at(camera: MapCamera) -> bool:
	return camera.zoomed_out_past(MapView.OPEN_HEXES_ACROSS / BORDER_HEXES_ACROSS)


## Takes the ranges of a view; null for none.
func show_view(view: GameView) -> void:
	_view = view
	_areas = { }
	_loops = { }
	if view != null:
		_areas = view.build_areas
		for seat: int in _areas:
			_loops[seat] = loops_of(_areas[seat])
	_drawn_for = []
	queue_redraw()


## Shows or hides the ranges and draws them again when the camera has moved.
func follow(camera: MapCamera, shown: bool) -> void:
	_camera = camera
	visible = shown
	var key: Array = [camera.center, camera.hex_size, camera.area]
	if shown and key != _drawn_for:
		_drawn_for = key
		queue_redraw()


## The outer edges of a set of spaces, and the edges of any holes in it. Nothing is drawn between
## two spaces of the set.
static func loops_of(spaces: PackedStringArray) -> Array[Loop]:
	var inside: Dictionary[Vector2i, bool] = { }
	for space in spaces:
		if MapLayout.has_space(space):
			inside[MapLayout.hex_of(space)] = true
	var corners := MapLayout.unit_corners()
	# Each side on the edge, from one corner to the next, keyed by whole numbers so that the sides
	# of two hexes meet exactly. Three hexes share a corner and each pair of them shares a side, so
	# a corner has one side leaving it.
	var following: Dictionary[Vector2i, Vector2i] = { }
	var starts: Dictionary[Vector2i, Vector2] = { }
	for hex in inside:
		var center := MapLayout.unit_center(hex)
		for side in 6:
			if inside.has(hex + ACROSS[side]):
				continue
			var from := center + corners[side]
			var key := _corner_key(from)
			starts[key] = from
			following[key] = _corner_key(center + corners[(side + 1) % 6])
	var found: Array[Loop] = []
	while not following.is_empty():
		var at: Vector2i = following.keys()[0]
		var points := PackedVector2Array()
		while following.has(at):
			points.append(starts[at])
			var next := following[at]
			following.erase(at)
			at = next
		found.append(_loop_through(points))
	return found


static func _corner_key(point: Vector2) -> Vector2i:
	return Vector2i(roundi(point.x / (MapLayout.SQRT3 / 2.0)), roundi(point.y / 0.5))


static func _loop_through(points: PackedVector2Array) -> Loop:
	var loop := Loop.new()
	loop.points = points
	var count := points.size()
	for index in count:
		# The sides run clockwise round the range on screen, so inside is a quarter turn right.
		var before := (points[index] - points[(index - 1 + count) % count]).normalized()
		var after := (points[(index + 1) % count] - points[index]).normalized()
		var first := -before.orthogonal()
		var second := -after.orthogonal()
		loop.inward.append((first + second) / (1.0 + first.dot(second)))
	return loop


## The tint of every range first, then the lines, so that no tint lies over a line.
func _draw() -> void:
	if _camera == null or not _camera.is_valid():
		return
	var rect := _camera.visible_unit_rect().grow(1.0)
	for seat: int in _areas:
		var color := GamePalette.range_tint(seat)
		for space in _areas[seat]:
			if MapLayout.has_space(space):
				if rect.has_point(MapLayout.unit_center(MapLayout.hex_of(space))):
					_paint_tint(space, MapLayout.corners(space, _camera), color)
	for seat: int in _loops:
		var lines: Array[PackedVector2Array] = []
		for loop: Loop in _loops[seat]:
			lines.append(loop.screen_points(_camera))
		for line in lines:
			_paint_line(line, GamePalette.range_rim(seat), RIM_WIDTH)
		for line in lines:
			_paint_line(line, GamePalette.range_line(seat), LINE_WIDTH)


## A method, so that a test can see what is drawn.
func _paint_tint(_space: String, corners: PackedVector2Array, color: Color) -> void:
	draw_colored_polygon(corners, color)


## A method, so that a test can see what is drawn.
func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
	draw_polyline(points, color, width, true)
