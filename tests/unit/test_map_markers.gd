extends GutTest
## Covers MapMarkers: one disc per unit the view contains and no others, their names and places
## inside a hex, the "+N" overflow, and the intel percent text.


func _unit(id: String, kind: String, space: String, seat: int = 0) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.id = id
	unit.kind = kind
	unit.space = space
	unit.seat = seat
	return unit


func _enemy(id: String, space: String) -> GameView.Enemy:
	var enemy := GameView.Enemy.new()
	enemy.id = id
	enemy.space = space
	return enemy


func _intel(level: int, rising: bool, changes_at: int = -1) -> GameView.Intel:
	var entry := GameView.Intel.new()
	entry.level = level
	entry.rising = rising
	entry.changes_at = changes_at
	return entry


## An empty view draws no discs: nothing is invented.
func test_no_units_no_markers() -> void:
	assert_eq(MapMarkers.for_view(GameView.new()).size(), 0)


## Own, allied and enemy entries each become one disc in their own space, with the short kind name,
## the seat number on an ally and "Rdr" for a raider.
func test_one_marker_per_view_entry() -> void:
	var view := GameView.new()
	view.own_units = [_unit("o1", "soldier", "0,0")]
	view.ally_units = [_unit("-2,0", "scout", "1,-1", 2)]
	view.enemies = [_enemy("e1", "2,-2")]
	var got: Array = []
	for marker in MapMarkers.for_view(view):
		var id := marker.unit.id if marker.unit != null else ""
		got.append([marker.faction, marker.space, marker.label, id])
	assert_eq(
		got,
		[
			[MapMarkers.Faction.OWN, "0,0", "Sld", "o1"],
			[MapMarkers.Faction.ALLY, "1,-1", "Sct 2", "-2,0"],
			[MapMarkers.Faction.ENEMY, "2,-2", "Rdr", ""],
		],
	)


## The unit kinds have their short names; a kind the client does not know is shortened.
func test_kind_names() -> void:
	var rows := { "soldier": "Sld", "scout": "Sct", "wagon": "Wag", "": "" }
	for kind: String in rows:
		assert_eq(MapMarkers.kind_name(kind), rows[kind], "'%s'" % kind)


## A Builder away from its hold has a disc of its own, which no unit id names; one at its hold or
## lost has none, and another seat's carries its seat number.
func test_builders_away_have_discs() -> void:
	var view := GameView.new()
	view.seat = 0
	for row: Array in [["at_hold", "-3,0"], ["working", "0,0"], ["away", ""], ["lost", ""]]:
		var builder := GameView.Builder.new()
		builder.state = row[0]
		builder.space = row[1]
		view.own_builders.append(builder)
	var other := GameView.OtherBuilder.new()
	other.seat = 2
	other.space = "1,-1"
	view.other_builders = [other]
	var got: Array = []
	for marker in MapMarkers.for_view(view):
		got.append([marker.faction, marker.space, marker.label, marker.unit, marker.builder_seat])
	assert_eq(
		got,
		[
			[MapMarkers.Faction.OWN, "0,0", "Bld", null, 0],
			[MapMarkers.Faction.ALLY, "1,-1", "Bld 2", null, 2],
		],
	)


## Units sharing a space get different places, all inside the hex, for every count up to the limit.
func test_discs_in_one_hex_do_not_overlap() -> void:
	for count in range(1, MapMarkers.MAX_DISCS + 1):
		var view := GameView.new()
		for index in count:
			view.own_units.append(_unit("u%d" % index, "scout", "0,0"))
		var markers := MapMarkers.for_view(view)
		assert_eq(markers.size(), count)
		for first in markers.size():
			assert_lt(markers[first].offset.length(), 0.8, "inside the hex, count %d" % count)
			for second in range(first + 1, markers.size()):
				var gap := markers[first].offset.distance_to(markers[second].offset)
				assert_gte(gap, MapView.DISC_RADIUS * 2.0, "count %d" % count)


## Past the limit the last place says how many are not drawn, and other spaces are unaffected.
func test_overflow_says_how_many_are_hidden() -> void:
	var view := GameView.new()
	for index in 9:
		view.own_units.append(_unit("u%d" % index, "scout", "0,0"))
	view.enemies = [_enemy("e1", "2,-2")]
	var here: Array[String] = []
	var elsewhere := 0
	for marker in MapMarkers.for_view(view):
		if marker.space == "0,0":
			here.append(marker.label)
		else:
			elsewhere += 1
	assert_eq(here, ["Sct", "Sct", "Sct", "Sct", "Sct", "+4"] as Array[String])
	assert_eq(elsewhere, 1)


## The intel text is the whole percent rounded down at the asked time, so 100% appears only when
## full; a drained level shows nothing, and a rising one shows even at zero.
func test_intel_text() -> void:
	var rows: Array[Array] = [
		# level, rising, changes_at, server time, text, full
		[0, true, 5000, 1000, "0%", false],
		[9999, true, -1, 1000, "0%", false],
		[10000, true, -1, 1000, "1%", false],
		[999999, true, -1, 1000, "99%", false],
		[1000000, true, -1, 1000, "100%", true],
		[1000000, false, 2000, 1001, "99%", false],
		[500000, false, 5000, 3000, "25%", false],
		[500000, false, 5000, 5000, "", false],
		[0, false, 5000, 1000, "", false],
		[500000, true, 5000, 3000, "75%", false],
		[500000, true, 5000, 5000, "100%", true],
	]
	for row: Array in rows:
		var level: int = row[0]
		var rising: bool = row[1]
		var changes_at: int = row[2]
		var at: int = row[3]
		var entry := _intel(level, rising, changes_at)
		assert_eq(MapMarkers.intel_text(entry, at, 1000), row[4], "row %s" % [row])
		assert_eq(MapMarkers.intel_is_full(entry, at, 1000), row[5], "row %s" % [row])


## The intel percent and arrow stay inside their hex, for every text width and at map sizes from
## tiny to larger than a phone's.
func test_intel_line_stays_inside_the_hex() -> void:
	var areas: Array[Rect2] = [
		Rect2(0, 0, 120, 90),
		Rect2(0, 0, 200, 200),
		Rect2(4, 4, 352, 300),
		Rect2(4, 4, 403, 440),
		Rect2(0, 0, 900, 900),
		Rect2(0, 0, 2000, 2000),
	]
	for area in areas:
		var camera := _camera(area)
		var radius := camera.hex_size
		var corners := MapLayout.corners("0,0", camera)
		var center := MapLayout.center_of("0,0", camera)
		for text: String in ["0%", "45%", "99%", "100%"]:
			var layout := MapView.intel_layout(radius, text)
			var bounds: Rect2 = layout["bounds"]
			var points: Array[Vector2] = [
				bounds.position,
				bounds.end,
				Vector2(bounds.position.x, bounds.end.y),
				Vector2(bounds.end.x, bounds.position.y),
			]
			for point in points:
				var inside := Geometry2D.is_point_in_polygon(center + point, corners)
				assert_true(inside, "%s at hex size %.1f: %s" % [text, radius, point])


## Down the hex nothing overlaps: both disc rows end above the intel line, and the bearer dots are
## under it.
func test_discs_dots_and_intel_do_not_overlap() -> void:
	var discs_end := MapMarkers.SECOND_ROW_Y + MapView.DISC_RADIUS
	var dots_start := MapView.IDLE_BEARER_Y - MapView.IDLE_BEARER_RADIUS
	for area: Rect2 in [Rect2(0, 0, 360, 360), Rect2(0, 0, 900, 900)]:
		var radius := _camera(area).hex_size
		var bounds: Rect2 = MapView.intel_layout(radius, "100%")["bounds"]
		assert_lte(discs_end, bounds.position.y / radius, "hex size %.1f" % radius)
		assert_lte(bounds.end.y / radius, dots_start, "hex size %.1f" % radius)


## A camera showing one hex, "0,0", fitted into `area`.
func _camera(area: Rect2) -> MapCamera:
	var spaces: Array[String] = ["0,0"]
	var camera := MapCamera.new()
	camera.setup(MapLayout.unit_bounds(spaces), area)
	return camera


## Holds, the market and the capital are named from the viewing seat's side and a town by its
## name alone, own, another seat's or unclaimed (#457); other spaces have no name and the order row
## falls back to the hex id.
func test_place_names() -> void:
	var view := GameView.new()
	view.seat = 1
	view.holds = { 0: "-3,0", 1: "3,-3" }
	view.towns = { "1,1": 1, "2,2": 0, "4,4": GameView.UNCLAIMED }
	view.town_reserved = { "1,1": 1, "2,2": 0, "4,4": 0 }
	view.town_names = { "1,1": "Marrowford", "2,2": "Cinderwick", "4,4": "Thistlecombe" }
	view.market = "0,0"
	view.capital.assign(["0,1"])
	var expected := {
		"3,-3": "your hold", "-3,0": "Seat 0's hold", "1,1": "Marrowford", "2,2": "Cinderwick",
		"4,4": "Thistlecombe", "0,0": "the market", "0,1": "the capital", "9,9": "",
	}
	for space: String in expected:
		assert_eq(MapMarkers.place_name(view, space), expected[space], space)
	assert_eq(MapMarkers.space_label(view, "3,-3"), "your hold")
	assert_eq(MapMarkers.space_label(view, "9,9"), "9,9")
