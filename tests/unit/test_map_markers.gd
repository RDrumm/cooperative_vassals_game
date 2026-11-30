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
## the seat number on an ally and "Enemy" for an enemy.
func test_one_marker_per_view_entry() -> void:
	var view := GameView.new()
	view.own_units = [_unit("o1", "soldier", "hub")]
	view.ally_units = [_unit("a1", "builder", "b2", 2)]
	view.enemies = [_enemy("e1", "b1")]
	var got: Array = []
	for marker in MapMarkers.for_view(view):
		var id := marker.unit.id if marker.unit != null else ""
		got.append([marker.faction, marker.space, marker.label, id])
	assert_eq(
		got,
		[
			[MapMarkers.Faction.OWN, "hub", "Sld", "o1"],
			[MapMarkers.Faction.ALLY, "b2", "Bld 2", "a1"],
			[MapMarkers.Faction.ENEMY, "b1", "Enemy", ""],
		],
	)


## The three unit kinds have their short names; a kind the client does not know is shortened.
func test_kind_names() -> void:
	var rows := { "soldier": "Sld", "scout": "Sct", "builder": "Bld", "wagon": "Wag", "": "" }
	for kind: String in rows:
		assert_eq(MapMarkers.kind_name(kind), rows[kind], "'%s'" % kind)


## Units sharing a space get different places, all inside the hex, for every count up to the limit.
func test_discs_in_one_hex_do_not_overlap() -> void:
	for count in range(1, MapMarkers.MAX_DISCS + 1):
		var view := GameView.new()
		for index in count:
			view.own_units.append(_unit("u%d" % index, "scout", "hub"))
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
		view.own_units.append(_unit("u%d" % index, "scout", "hub"))
	view.enemies = [_enemy("e1", "b1")]
	var here: Array[String] = []
	var elsewhere := 0
	for marker in MapMarkers.for_view(view):
		if marker.space == "hub":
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
