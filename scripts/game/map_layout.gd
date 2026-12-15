class_name MapLayout
extends RefCounted
## Where the fixed map's hexes are drawn inside a pixel area, which space a point is in, and the
## space a bearer is in and its progress along its edge at a given server time. The hexes are
## pointy-topped. "Hex size" is the distance from a hex's centre to a corner.
##
## Games now use generated maps, whose spaces are not in this table, so the client draws none of
## them; only the server's test fixture matches it (designer, 2026-12-15).
## Remove when: #335

## Each space's hex in axial coordinates (q, r), copied from `HEXES` in server/test/fixtures/map.ts;
## tests/unit/test_contract.gd fails when the two differ.
const HEXES: Dictionary[String, Vector2i] = {
	"A_hold": Vector2i(-3, 0),
	"a1": Vector2i(-2, 0),
	"a2": Vector2i(-1, 0),
	"hub": Vector2i(0, 0),
	"b2": Vector2i(1, -1),
	"b1": Vector2i(2, -2),
	"B_hold": Vector2i(3, -3),
	"c1": Vector2i(0, 1),
	"C_hold": Vector2i(0, 2),
}
## The hold of seat 0, 1 and 2 on the fixed map.
const HOLDS: Array[String] = ["A_hold", "B_hold", "C_hold"]


static func has_space(space: String) -> bool:
	return HEXES.has(space)


static func hold_for_seat(seat: int) -> String:
	if seat >= 0 and seat < HOLDS.size():
		return HOLDS[seat]
	return ""


## Whether two hexes share a side (each hex has up to six such neighbours).
static func shares_side(a: Vector2i, b: Vector2i) -> bool:
	var d := a - b
	return maxi(maxi(absi(d.x), absi(d.y)), absi(d.x + d.y)) == 1


## A hex's centre when the hex size is 1 and hex (0, 0) is at the origin.
static func unit_center(hex: Vector2i) -> Vector2:
	return Vector2(sqrt(3.0) * (hex.x + hex.y / 2.0), 1.5 * hex.y)


## The rectangle all the map's hexes cover at hex size 1.
static func unit_bounds() -> Rect2:
	var low := Vector2(INF, INF)
	var high := Vector2(-INF, -INF)
	var half := Vector2(sqrt(3.0) / 2.0, 1.0)
	for hex: Vector2i in HEXES.values():
		low = low.min(unit_center(hex) - half)
		high = high.max(unit_center(hex) + half)
	return Rect2(low, high - low)


## The largest hex size at which the whole map fits in `area`, never below 0.
static func hex_size(area: Rect2) -> float:
	var bounds := unit_bounds()
	return maxf(0.0, minf(area.size.x / bounds.size.x, area.size.y / bounds.size.y))


## The pixel centre of a space's hex, with the map centred in `area`. An unknown space gets the
## middle of the area.
static func center_of(space: String, area: Rect2) -> Vector2:
	if not has_space(space):
		return area.get_center()
	var from_middle := unit_center(HEXES[space]) - unit_bounds().get_center()
	return area.get_center() + from_middle * hex_size(area)


## The six corners of a space's hex, in order, starting at the top.
static func corners(space: String, area: Rect2) -> PackedVector2Array:
	var center := center_of(space, area)
	var radius := hex_size(area)
	var points := PackedVector2Array()
	for index in 6:
		points.append(center + Vector2.from_angle(deg_to_rad(60.0 * index - 90.0)) * radius)
	return points


## The space whose hex holds `point`, or "" when the point is on no hex.
static func space_at(point: Vector2, area: Rect2) -> String:
	if hex_size(area) <= 0.0:
		return ""
	for space: String in HEXES:
		if Geometry2D.is_point_in_polygon(point, corners(space, area)):
			return space
	return ""


## The space a travelling bearer is in at `server_ms`: the space it left until it arrives, then the
## space it arrives at. A unit is never between spaces.
static func space_of(travel: GameView.Travel, server_ms: int) -> String:
	if server_ms >= travel.arrives_at:
		return travel.to_space
	return travel.from_space


## Where a bearer is drawn: the centre of the space it is in.
static func bearer_space_position(travel: GameView.Travel, server_ms: int, area: Rect2) -> Vector2:
	return center_of(space_of(travel, server_ms), area)


## The point along the travel's edge at `server_ms`. Only for the progress marker (a testing aid);
## the bearer or unit itself is drawn in its space.
static func progress_position(travel: GameView.Travel, server_ms: int, area: Rect2) -> Vector2:
	var start := center_of(travel.from_space, area)
	var end := center_of(travel.to_space, area)
	return start.lerp(end, travel.progress(server_ms))
