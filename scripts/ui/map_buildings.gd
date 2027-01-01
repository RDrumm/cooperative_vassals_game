class_name MapBuildings
extends RefCounted
## The sites and resource buildings on the map (#506), drawn on `MapView` under the units
## (`under_units`): the view's own ones that are on the map and every other one it is sent, each in
## its owner's colour, another seat's also with its seat number. While a building is being chosen
## its Wagons' routes are dashed: the materials' from the hold and the goods' to the town. So is the
## way of the Wagon that would claim an outer town (#505), in the player's colour (#586).

## Where a building stands, in hex sizes from the hex's centre: below the row of discs.
const OFFSET := Vector2(0.0, 0.36)
## The seat number's place beside another seat's building.
const SEAT_OFFSET := Vector2(0.34, 0.5)
const DASH := 0.25
const ROUTE_WIDTH := 3.0

var map: MapView
## The route of the building the player is being offered; null for none.
var preview: BuildPreview = null
## The way of the claim the player is being offered, hold to town; empty for none.
var claim_route: Array[String] = []


## One site or building to draw.
class Mark:
	extends RefCounted
	var seat: int = 0
	var space: String = ""
	var kind: String = ""
	var built: bool = false


func _init(p_map: MapView) -> void:
	map = p_map
	map.under_units.connect(_draw_all)


## Everything to draw for `view`: an own site is left out until its Builder has arrived, as it is
## for the other seats.
static func marks(view: GameView) -> Array[Mark]:
	var found: Array[Mark] = []
	for building in view.buildings.own:
		if building.on_map:
			found.append(_mark(view.seat, building.space, building.kind, building.built))
	for other in view.buildings.others:
		found.append(_mark(other.seat, other.space, other.kind, other.built))
	return found.filter(
		func(mark: Mark) -> bool:
			return MapLayout.has_space(mark.space) and view.spaces.has(mark.space)
	)


static func _mark(seat: int, space: String, kind: String, built: bool) -> Mark:
	var mark := Mark.new()
	mark.seat = seat
	mark.space = space
	mark.kind = kind
	mark.built = built
	return mark


## The pixel points of a route: the centre of each of its hexes.
func route_points(route: Array[String]) -> PackedVector2Array:
	var points := PackedVector2Array()
	for space in route:
		if not MapLayout.has_space(space):
			break
		points.append(MapLayout.center_of(space, map.camera))
	return points


func _draw_all() -> void:
	if map.view == null or not map.camera.is_valid():
		return
	var radius := map.camera.hex_size
	var pixel := MapGround.art_pixel(radius)
	for mark in marks(map.view):
		var center := MapLayout.center_of(mark.space, map.camera)
		var fogged := not map.view.vision.has(mark.space)
		_draw_building(mark, center + OFFSET * radius, pixel, fogged)
		if mark.seat != map.view.seat and radius >= MapView.DETAIL_MIN_SIZE:
			_draw_seat(center + SEAT_OFFSET * radius, mark.seat)
	if preview != null:
		_draw_route(preview.materials_route, GamePalette.DESTINATION, radius)
		_draw_route(preview.product_route, GamePalette.FULL_INTEL, radius)
	_draw_route(claim_route, GamePalette.player_color(map.view.seat), radius)


## A method, so that a test can see what is drawn.
func _draw_building(mark: Mark, at: Vector2, pixel: float, fogged: bool) -> void:
	MapSprites.building(mark.kind, mark.seat, mark.built).paint(map, at, pixel, fogged)


func _draw_seat(at: Vector2, seat: int) -> void:
	var font := ThemeDB.fallback_font
	var size := MapView.TEXT_MIN_SIZE + 2
	var text := str(seat)
	map.draw_string_outline(
		font, at, text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, 4, GamePalette.TEXT_OUTLINE
	)
	map.draw_string(font, at, text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, GamePalette.TEXT)


func _draw_route(route: Array[String], color: Color, radius: float) -> void:
	var points := route_points(route)
	var dash := clampf(radius * DASH, 3.0, 10.0)
	for index in range(1, points.size()):
		map.draw_dashed_line(
			points[index - 1], points[index], GamePalette.LINE, ROUTE_WIDTH + 2.0, dash
		)
		map.draw_dashed_line(points[index - 1], points[index], color, ROUTE_WIDTH, dash)
