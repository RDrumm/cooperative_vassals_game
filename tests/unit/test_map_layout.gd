extends GutTest
## Covers MapLayout's hex geometry as tables: reading a space id as a hex, which hexes share a side,
## where hexes sit at any zoom and pan, which space a tapped pixel is in (round trip with the hex
## centres and corners, and at the seams between hexes), and the progress marker's position.

const TOLERANCE := Vector2(0.001, 0.001)
## Areas of different shapes: portrait, landscape, square, offset and small.
const AREAS: Array[Rect2] = [
	Rect2(0, 0, 400, 400),
	Rect2(4, 8, 360, 720),
	Rect2(0, 0, 900, 200),
	Rect2(50, 30, 120, 90),
]
## Every hex within two steps of (0, 0) plus a few far ones, written as space ids.
const SPACES: Array[String] = ["0,0", "1,0", "-1,0", "0,1", "0,-1", "1,-1", "-1,1", "5,-3", "-12,7"]


func _camera(area: Rect2) -> MapCamera:
	var spaces: Array[String] = []
	spaces.assign(SPACES)
	var camera := MapCamera.new()
	camera.setup(MapLayout.unit_bounds(spaces), area)
	return camera


## An id is "q,r" with two whole numbers (negative allowed) and nothing else.
func test_space_ids_are_hex_coordinates() -> void:
	var good := { "0,0": Vector2i(0, 0), "-3,2": Vector2i(-3, 2), "12,-11": Vector2i(12, -11) }
	for id: String in good:
		assert_true(MapLayout.has_space(id), id)
		assert_eq(MapLayout.hex_of(id), good[id], id)
		assert_eq(MapLayout.space_of_hex(good[id]), id)
	for bad: String in ["", "hub", "1", "1,", ",2", "1,2,3", "1.5,2", "a,b", " 1,2", "A_hold"]:
		assert_false(MapLayout.has_space(bad), "'%s'" % bad)
		assert_eq(MapLayout.hex_of(bad), Vector2i.ZERO, "'%s'" % bad)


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


## At the fit zoom every hex lies wholly inside the area, hexes that share a side are one hex width
## apart and all others farther, and the map touches the area's edges along its tighter direction.
func test_map_fits_the_area() -> void:
	for area in AREAS:
		var camera := _camera(area)
		var low := Vector2(INF, INF)
		var high := Vector2(-INF, -INF)
		for space in SPACES:
			for corner in MapLayout.corners(space, camera):
				low = low.min(corner)
				high = high.max(corner)
			for other in SPACES:
				if other == space:
					continue
				var from := MapLayout.center_of(space, camera)
				var gap := from.distance_to(MapLayout.center_of(other, camera))
				var width := MapLayout.SQRT3 * camera.hex_size
				var sides := MapLayout.shares_side(MapLayout.hex_of(space), MapLayout.hex_of(other))
				if sides:
					assert_almost_eq(gap, width, 0.001, "%s-%s in %s" % [space, other, area])
				else:
					assert_gt(gap, width * 1.5, "%s-%s in %s" % [space, other, area])
		assert_true(area.grow(0.001).has_point(low), "low corner in %s" % area)
		assert_true(area.grow(0.001).has_point(high), "high corner in %s" % area)
		var spare := area.size - (high - low)
		assert_almost_eq(minf(spare.x, spare.y), 0.0, 0.01, "fills %s" % area)


## A tap at a hex's centre, or well inside any of its six sides, is that space, at the fit zoom and
## after zooming in and panning (the tap mapping follows the camera).
func test_space_at_inside_each_hex_at_any_zoom() -> void:
	for area in AREAS:
		var camera := _camera(area)
		for step in 3:
			for space in SPACES:
				var center := MapLayout.center_of(space, camera)
				if not area.has_point(center):
					continue
				var label := "%s step %d in %s" % [space, step, area]
				assert_eq(MapLayout.space_at(center, camera), space, label)
				var corners := MapLayout.corners(space, camera)
				for index in corners.size():
					var side := (corners[index] + corners[(index + 1) % 6]) / 2.0
					var inside := center.lerp(side, 0.9)
					if area.has_point(inside):
						assert_eq(MapLayout.space_at(inside, camera), space, "%s side %d" % [label, index])
			camera.zoom_about(area.get_center(), 2.0)
			camera.pan_by(Vector2(13, -7))


## A point beyond the hexes names a hex that is not in the view's list (the view checks), and a
## camera with no size names none.
func test_space_at_off_the_map_and_without_a_size() -> void:
	var camera := _camera(Rect2(0, 0, 400, 400))
	var far := MapLayout.space_at(Vector2(100000, 100000), camera)
	assert_false(SPACES.has(far), far)
	assert_eq(MapLayout.space_at(Vector2.ZERO, MapCamera.new()), "")
	var flat := MapCamera.new()
	flat.setup(Rect2(0, 0, 10, 10), Rect2(0, 0, 0, 0))
	assert_eq(MapLayout.space_at(Vector2.ZERO, flat), "")


## Bounds cover exactly the hexes given; nothing valid gives an empty rectangle.
func test_unit_bounds() -> void:
	var none: Array[String] = ["", "hub"]
	assert_eq(MapLayout.unit_bounds(none), Rect2())
	var one: Array[String] = ["0,0"]
	var expected := Rect2(Vector2(-MapLayout.SQRT3 / 2.0, -1.0), Vector2(MapLayout.SQRT3, 2.0))
	assert_eq(MapLayout.unit_bounds(one), expected)


## The progress marker goes from the centre of the space left to the centre of the space ahead as
## the server time passes, along both axes, and stops at the ends.
func test_progress_marker_on_a_sloped_edge() -> void:
	var travel := GameView.Travel.new()
	travel.from_space = "0,0"
	travel.to_space = "0,1"
	travel.departed_at = 100
	travel.arrives_at = 500
	var camera := _camera(Rect2(0, 0, 400, 400))
	var start := MapLayout.center_of("0,0", camera)
	var end := MapLayout.center_of("0,1", camera)
	assert_ne(start.x, end.x)
	assert_ne(start.y, end.y)
	var rows := { 0: 0.0, 100: 0.0, 200: 0.25, 500: 1.0, 900: 1.0 }
	for server_ms: int in rows:
		var weight: float = rows[server_ms]
		var got := MapLayout.progress_position(travel, server_ms, camera)
		assert_almost_eq(got, start.lerp(end, weight), TOLERANCE, "at %d" % server_ms)
