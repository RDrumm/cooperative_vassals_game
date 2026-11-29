extends GutTest
## Covers the boundaries of MapLayout as tables: the seat to hold mapping at and beyond its ends,
## the fallback for an unknown space, where the spaces are drawn, pixel scaling, and the progress
## marker's position.

const TOLERANCE := Vector2(0.0001, 0.0001)


## Seats 0 to 2 have their holds; any seat outside that range has none.
func test_hold_for_seat_boundaries() -> void:
	var holds := { -100: "", -1: "", 0: "A_hold", 1: "B_hold", 2: "C_hold", 3: "", 100: "" }
	for seat: int in holds:
		assert_eq(MapLayout.hold_for_seat(seat), holds[seat], "seat %d" % seat)


## A known space is drawn at its table entry; an unknown name falls back to the middle of the map.
func test_position_of_known_and_unknown_spaces() -> void:
	for space: String in MapLayout.POSITIONS:
		assert_eq(MapLayout.position_of(space), MapLayout.POSITIONS[space], space)
	for unknown: String in ["", "nowhere", "a_hold", "A_hold "]:
		assert_eq(MapLayout.position_of(unknown), Vector2(0.5, 0.5), "'%s'" % unknown)


## Every space is inside the map area and no two spaces are drawn on the same point.
func test_positions_are_distinct_and_inside_the_map() -> void:
	var seen: Array[Vector2] = []
	for space: String in MapLayout.POSITIONS:
		var point := MapLayout.position_of(space)
		assert_between(point.x, 0.0, 1.0, "%s x" % space)
		assert_between(point.y, 0.0, 1.0, "%s y" % space)
		assert_false(seen.has(point), "%s shares its point" % space)
		seen.append(point)


## Fractions scale by the area's size on each axis and are offset by its position, including both
## corners.
func test_to_pixels() -> void:
	var area := Rect2(10, 20, 100, 400)
	var rows := {
		Vector2(0, 0): Vector2(10, 20),
		Vector2(1, 1): Vector2(110, 420),
		Vector2(0.25, 0.75): Vector2(35, 320),
		Vector2(1, 0): Vector2(110, 20),
	}
	for fraction: Vector2 in rows:
		var want: Vector2 = rows[fraction]
		assert_almost_eq(MapLayout.to_pixels(fraction, area), want, TOLERANCE, str(fraction))


## The progress marker goes from the space left to the space ahead as the server time passes,
## along both axes, and stops at the ends.
func test_progress_marker_on_a_sloped_edge() -> void:
	var travel := GameView.Travel.new()
	travel.from_space = "hub"
	travel.to_space = "c1"
	travel.departed_at = 100
	travel.arrives_at = 500
	var start := MapLayout.position_of("hub")
	var end := MapLayout.position_of("c1")
	var rows := { 0: 0.0, 100: 0.0, 200: 0.25, 500: 1.0, 900: 1.0 }
	for server_ms: int in rows:
		var weight: float = rows[server_ms]
		var got := MapLayout.bearer_position(travel, server_ms)
		assert_almost_eq(got, start.lerp(end, weight), TOLERANCE, "at %d" % server_ms)
