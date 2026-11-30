extends GutTest
## Covers MapLayout's hex geometry as tables: the seat to hold mapping at and beyond its ends, which
## hexes share a side, that the map fits any area without overlapping hexes, which space a tapped
## point is in, and the progress marker's position.

const TOLERANCE := Vector2(0.001, 0.001)
## Areas of different shapes: portrait, landscape, square, offset and small.
const AREAS: Array[Rect2] = [
	Rect2(0, 0, 400, 400),
	Rect2(4, 8, 360, 720),
	Rect2(0, 0, 900, 200),
	Rect2(50, 30, 120, 90),
]


## Seats 0 to 2 have their holds; any seat outside that range has none.
func test_hold_for_seat_boundaries() -> void:
	var holds := { -100: "", -1: "", 0: "A_hold", 1: "B_hold", 2: "C_hold", 3: "", 100: "" }
	for seat: int in holds:
		assert_eq(MapLayout.hold_for_seat(seat), holds[seat], "seat %d" % seat)


## Each of a hex's six neighbours shares a side with it; the hex itself and hexes two steps away
## do not.
func test_shares_side() -> void:
	var center := Vector2i(2, -1)
	var near: Array[Vector2i] = [
		Vector2i(1, 0), Vector2i(-1, 0), Vector2i(0, 1),
		Vector2i(0, -1), Vector2i(1, -1), Vector2i(-1, 1),
	]
	for step in near:
		assert_true(MapLayout.shares_side(center, center + step), "neighbour %s" % step)
	var far: Array[Vector2i] = [
		Vector2i(0, 0), Vector2i(1, 1), Vector2i(-1, -1), Vector2i(2, 0), Vector2i(2, -1),
	]
	for step in far:
		assert_false(MapLayout.shares_side(center, center + step), "not a neighbour %s" % step)


## In every area each hex lies wholly inside it, hexes that share a side are one hex width apart and
## all others farther, and the map touches the area's edges along its tighter direction.
func test_map_fits_the_area() -> void:
	for area in AREAS:
		var size := MapLayout.hex_size(area)
		var low := Vector2(INF, INF)
		var high := Vector2(-INF, -INF)
		for space: String in MapLayout.HEXES:
			for corner in MapLayout.corners(space, area):
				low = low.min(corner)
				high = high.max(corner)
			for other: String in MapLayout.HEXES:
				if other == space:
					continue
				var from := MapLayout.center_of(space, area)
				var gap := from.distance_to(MapLayout.center_of(other, area))
				var width := sqrt(3.0) * size
				if MapLayout.shares_side(MapLayout.HEXES[space], MapLayout.HEXES[other]):
					assert_almost_eq(gap, width, 0.001, "%s-%s in %s" % [space, other, area])
				else:
					assert_gt(gap, width * 1.5, "%s-%s in %s" % [space, other, area])
		assert_true(area.grow(0.001).has_point(low), "low corner in %s" % area)
		assert_true(area.grow(0.001).has_point(high), "high corner in %s" % area)
		var spare := area.size - (high - low)
		assert_almost_eq(minf(spare.x, spare.y), 0.0, 0.01, "fills %s" % area)


## A tap at a hex's centre, or well inside any of its six sides, is that space.
func test_space_at_inside_each_hex() -> void:
	for area in AREAS:
		for space: String in MapLayout.HEXES:
			var center := MapLayout.center_of(space, area)
			assert_eq(MapLayout.space_at(center, area), space, "%s in %s" % [space, area])
			var corners := MapLayout.corners(space, area)
			for index in corners.size():
				var side := (corners[index] + corners[(index + 1) % 6]) / 2.0
				var inside := center.lerp(side, 0.9)
				assert_eq(MapLayout.space_at(inside, area), space, "%s side %d" % [space, index])


## A point on no hex, and any point of an area too small to draw in, is no space.
func test_space_at_off_the_map() -> void:
	var area := Rect2(0, 0, 400, 400)
	var rows: Array[Vector2] = [
		Vector2(-10, -10), Vector2(1000, 1000), area.position, Vector2(399, 399),
	]
	for point in rows:
		assert_eq(MapLayout.space_at(point, area), "", str(point))
	assert_eq(MapLayout.space_at(Vector2.ZERO, Rect2(0, 0, 0, 0)), "")
	assert_eq(MapLayout.hex_size(Rect2(0, 0, -5, 100)), 0.0)


## A space the table does not know is not drawable and falls back to the middle of the area.
func test_unknown_spaces() -> void:
	var area := Rect2(10, 20, 100, 200)
	for unknown: String in ["", "nowhere", "a_hold", "A_hold "]:
		assert_false(MapLayout.has_space(unknown), "'%s'" % unknown)
		assert_eq(MapLayout.center_of(unknown, area), Vector2(60, 120), "'%s'" % unknown)


## The progress marker goes from the centre of the space left to the centre of the space ahead as
## the server time passes, along both axes, and stops at the ends.
func test_progress_marker_on_a_sloped_edge() -> void:
	var travel := GameView.Travel.new()
	travel.from_space = "hub"
	travel.to_space = "c1"
	travel.departed_at = 100
	travel.arrives_at = 500
	var area := Rect2(0, 0, 400, 400)
	var start := MapLayout.center_of("hub", area)
	var end := MapLayout.center_of("c1", area)
	assert_ne(start.x, end.x)
	assert_ne(start.y, end.y)
	var rows := { 0: 0.0, 100: 0.0, 200: 0.25, 500: 1.0, 900: 1.0 }
	for server_ms: int in rows:
		var weight: float = rows[server_ms]
		var got := MapLayout.progress_position(travel, server_ms, area)
		assert_almost_eq(got, start.lerp(end, weight), TOLERANCE, "at %d" % server_ms)
