class_name MapLayout
extends RefCounted
## Where a space's hex is drawn, which space a pixel is in, and the space a bearer is in and its
## progress along its edge at a given server time. A space's id is its hex in axial coordinates
## ("q,r", for example "-3,2"; designer, 2026-12-15), so no table is needed. The hexes are
## pointy-topped. "Hex size" is the distance from a hex's centre to a corner. Pixel positions come
## from a `MapCamera`.

const SQRT3 := 1.7320508075688772


## Whether `space` is a hex id ("q,r" with whole numbers).
static func has_space(space: String) -> bool:
	var parts := space.split(",")
	return parts.size() == 2 and parts[0].is_valid_int() and parts[1].is_valid_int()


## The hex of a space id; (0, 0) for an id that is not one (check `has_space` first).
static func hex_of(space: String) -> Vector2i:
	var parts := space.split(",")
	if parts.size() != 2 or not parts[0].is_valid_int() or not parts[1].is_valid_int():
		return Vector2i.ZERO
	return Vector2i(parts[0].to_int(), parts[1].to_int())


## The id of a hex.
static func space_of_hex(hex: Vector2i) -> String:
	return "%d,%d" % [hex.x, hex.y]


## The number of steps from one hex to another over the map.
static func hex_distance(a: Vector2i, b: Vector2i) -> int:
	var step := a - b
	return (absi(step.x) + absi(step.y) + absi(step.x + step.y)) / 2


## A hex's centre when the hex size is 1 and hex (0, 0) is at the origin.
static func unit_center(hex: Vector2i) -> Vector2:
	return Vector2(SQRT3 * (hex.x + hex.y / 2.0), 1.5 * hex.y)


## The rectangle all the given spaces' hexes cover at hex size 1; empty for no (valid) spaces.
static func unit_bounds(spaces: Array[String]) -> Rect2:
	var low := Vector2(INF, INF)
	var high := Vector2(-INF, -INF)
	var half := Vector2(SQRT3 / 2.0, 1.0)
	for space in spaces:
		if not has_space(space):
			continue
		var center := unit_center(hex_of(space))
		low = low.min(center - half)
		high = high.max(center + half)
	if low.x > high.x:
		return Rect2()
	return Rect2(low, high - low)


## The pixel centre of a space's hex.
static func center_of(space: String, camera: MapCamera) -> Vector2:
	return camera.to_screen(unit_center(hex_of(space)))


## The six corners of a space's hex at hex size 1 around its centre, in order, starting at the top.
static func unit_corners() -> PackedVector2Array:
	var points := PackedVector2Array()
	for index in 6:
		points.append(Vector2.from_angle(deg_to_rad(60.0 * index - 90.0)))
	return points


## The six corners of a space's hex in pixels.
static func corners(space: String, camera: MapCamera) -> PackedVector2Array:
	var center := center_of(space, camera)
	var points := PackedVector2Array()
	for corner in unit_corners():
		points.append(center + corner * camera.hex_size)
	return points


## The space whose hex holds the pixel `point`, or "" while the camera has no size. It does not
## know which spaces exist: a point beyond the map's edge names a hex that is not in the view.
static func space_at(point: Vector2, camera: MapCamera) -> String:
	if not camera.is_valid():
		return ""
	return space_of_hex(hex_at(camera.to_unit(point)))


## The hex that holds a unit point.
static func hex_at(unit: Vector2) -> Vector2i:
	return _round_hex(SQRT3 / 3.0 * unit.x - unit.y / 3.0, 2.0 / 3.0 * unit.y)


## The hex a fractional axial position falls in (cube rounding).
static func _round_hex(q: float, r: float) -> Vector2i:
	var x := q
	var z := r
	var y := -x - z
	var rx := roundf(x)
	var ry := roundf(y)
	var rz := roundf(z)
	var dx := absf(rx - x)
	var dy := absf(ry - y)
	var dz := absf(rz - z)
	if dx > dy and dx > dz:
		rx = -ry - rz
	elif dy > dz:
		ry = -rx - rz
	else:
		rz = -rx - ry
	return Vector2i(int(rx), int(rz))


## The space a travelling bearer is in at `server_ms`: the space it left until it arrives, then the
## space it arrives at. One that a fight stopped stays in the space it left, whatever the time. A
## unit is never between spaces.
static func space_of(travel: GameView.Travel, server_ms: int) -> String:
	if server_ms >= travel.arrives_at and not travel.waiting:
		return travel.to_space
	return travel.from_space


## Where a bearer is drawn: the centre of the space it is in.
static func bearer_space_position(
		travel: GameView.Travel,
		server_ms: int,
		camera: MapCamera,
) -> Vector2:
	return center_of(space_of(travel, server_ms), camera)


## The point along the travel's edge at `server_ms`. Only for the progress marker (a testing aid);
## the bearer or unit itself is drawn in its space.
static func progress_position(
		travel: GameView.Travel,
		server_ms: int,
		camera: MapCamera,
) -> Vector2:
	var start := center_of(travel.from_space, camera)
	var end := center_of(travel.to_space, camera)
	return start.lerp(end, travel.progress(server_ms))
