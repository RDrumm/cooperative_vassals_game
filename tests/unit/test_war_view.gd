extends GutTest
## Covers how the app shows raiders, fights, wounds, damaged spaces, repairs, stopped walkers and
## lost bearers (#421): what the parser reads, what the map draws and leaves still, and what the
## order row says about a selected unit.

const SIZE := Vector2(360, 300)
const SPACES: Array[String] = ["-3,0", "-2,0", "-1,0", "0,0"]
const HOUR_MS := 3600000


## A MapView that notes which marks its drawing asks for, and still draws them.
class RecordingMap:
	extends MapView

	var drawn: Array[String] = []

	func _draw_raider(at: Vector2, radius: float) -> void:
		drawn.append("raider")
		super(at, radius)

	func _draw_fight_ring(space: String, radius: float) -> void:
		drawn.append("ring %s" % space)
		super(space, radius)

	func _draw_health(at: Vector2, radius: float, unit: GameView.Unit) -> void:
		drawn.append("health %s" % unit.id)
		super(at, radius, unit)

	func _draw_progress_dot(at: Vector2, dot: float, color: Color) -> void:
		drawn.append("progress")
		super(at, dot, color)

	func _draw_lost_text(at: Vector2, text: String, radius: float) -> void:
		drawn.append("lost text")
		super(at, text, radius)

	func _draw_pause(at: Vector2, radius: float) -> void:
		drawn.append("pause")
		super(at, radius)

	func _draw_damaged_space(space: String, center: Vector2, radius: float) -> void:
		drawn.append("damaged %s" % space)
		super(space, center, radius)

	func _draw_repair(space: String, at: Vector2, badge: float) -> void:
		drawn.append("repair %s" % space)
		super(space, at, badge)

	func _draw_idle_bearer(at: Vector2, dot: float, lost: bool) -> void:
		drawn.append("lost" if lost else "home")
		super(at, dot, lost)


## Loads one golden contract file.
func _golden(file_name: String) -> Dictionary:
	var path := "res://tests/contract/" + file_name
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func _view() -> GameView:
	var view := GameView.new()
	view.spaces.assign(SPACES)
	view.vision.assign(SPACES)
	view.holds = { 0: "-3,0" }
	return view


func _unit(id: String, space: String, health: int = 2, fighting: bool = false) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.id = id
	unit.kind = "soldier"
	unit.space = space
	unit.health = health
	unit.max_health = 2
	unit.fighting = fighting
	return unit


func _travel(waiting: bool) -> GameView.Travel:
	var travel := GameView.Travel.new()
	travel.from_space = "-2,0"
	travel.to_space = "-1,0"
	travel.destination = "0,0"
	travel.arrives_at = HOUR_MS
	travel.waiting = waiting
	return travel


func _lost(returns_at: int) -> GameView.OwnBearer:
	var bearer := GameView.OwnBearer.new()
	bearer.state = "lost"
	bearer.returns_at = returns_at
	return bearer


## Draws `view` once on a recording map and returns what it asked for.
func _drawn(view: GameView) -> Array[String]:
	var map := RecordingMap.new()
	map.size = SIZE
	map.clock = ServerClock.new()
	add_child_autofree(map)
	map.view = view
	await wait_process_frames(2)
	map.drawn.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	return map.drawn


## A raider is drawn as a raider, a fight gets one ring however many are in it, and only a Soldier
## short of health gets health boxes (an ally's too).
func test_map_marks_raider_fight_and_wounds() -> void:
	var view := _view()
	view.own_units = [_unit("well", "-2,0"), _unit("hurt", "-1,0", 1, true)]
	view.ally_units = [_unit("ally", "-1,0", 1)]
	var raider := GameView.Enemy.new()
	raider.id = "r"
	raider.space = "-1,0"
	raider.fighting = true
	view.enemies = [raider]
	var drawn := await _drawn(view)
	assert_has(drawn, "raider")
	assert_eq(drawn.count("ring -1,0"), drawn.count("raider"), "one ring per fight")
	assert_has(drawn, "health hurt")
	assert_has(drawn, "health ally")
	assert_does_not_have(drawn, "health well")


## Every damaged space is marked and the roads into and out of it are broken; another road stays.
func test_map_marks_damaged_spaces_and_their_roads() -> void:
	var view := _view()
	view.damaged = ["-3,0"]
	for pair: Array in [["-3,0", "-2,0"], ["-1,0", "0,0"]]:
		var edge := GameView.Edge.new()
		edge.from_space = pair[0]
		edge.to_space = pair[1]
		edge.road_condition = 0.0 if pair[0] == "-3,0" else 100.0
		view.edges.append(edge)
	assert_has(await _drawn(view), "damaged -3,0")
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	var roads := map.ground.roads
	var damaged := MapRoads.Road.DAMAGED
	assert_eq(roads.road_at(Vector2i(-3, 0), Vector2i.RIGHT), damaged)
	assert_eq(roads.road_at(Vector2i(-2, 0), Vector2i.LEFT), damaged, "its other half too")
	assert_eq(roads.road_at(Vector2i(-1, 0), Vector2i.RIGHT), MapRoads.Road.WHOLE)


## A space an own Builder repairs has a badge with nothing selected, one however many Builders work
## on it, also when the space is outside the vision; an idle Builder and another seat's mark none.
func test_map_marks_only_own_repairs() -> void:
	var view := _view()
	view.damaged = ["-1,0", "0,0"]
	view.vision.assign(["-3,0", "-2,0"])
	var builder := _unit("b", "-2,0", -1)
	builder.kind = "builder"
	view.own_units = [builder]
	var ally := _unit("a", "-1,0", -1)
	ally.kind = "builder"
	ally.repair_space = "0,0"
	view.ally_units = [ally]
	assert_eq((await _drawn(view)).filter(_is_repair), [], "idle own, repairing ally")
	builder.repair_space = "-1,0"
	var other := _unit("b2", "-2,0", -1)
	other.kind = "builder"
	other.repair_space = "-1,0"
	view.own_units = [builder, other]
	assert_eq(MapMarkers.repair_spaces(view), ["-1,0"] as Array[String])
	var drawn := (await _drawn(view)).filter(_is_repair)
	assert_gt(drawn.size(), 0)
	assert_eq(drawn.count("repair -1,0"), drawn.size(), "the own repair alone")


## The repair badge is drawn when the hexes are too small for names, at a smallest size, and is left
## out for a space the view does not contain.
func test_repair_badge_zoomed_out_and_unknown_space() -> void:
	var view := _view()
	var builder := _unit("b", "-2,0", -1)
	builder.repair_space = "-1,0"
	view.own_units = [builder]
	var map := RecordingMap.new()
	map.size = SIZE
	map.clock = ServerClock.new()
	add_child_autofree(map)
	map.view = view
	await wait_process_frames(2)
	map.camera.hex_size = 8.0
	map.drawn.clear()
	map.queue_redraw()
	await wait_process_frames(2)
	assert_has(map.drawn, "repair -1,0")
	assert_eq(MapWarArt.repair_size(8.0, 1), 5.0, "a smallest size")
	builder.repair_space = "5,5"
	assert_eq((await _drawn(view)).filter(_is_repair), [])


## The repair badge is clear of every disc of a single row and of two rows, in a zoomed-in hex.
func test_repair_badge_is_clear_of_the_discs() -> void:
	for count in range(1, MapMarkers.MAX_DISCS + 1):
		var view := _view()
		for index in count:
			view.own_units.append(_unit("s%d" % index, "-3,0"))
		var map: MapView = autofree(MapView.new())
		map.size = SIZE
		map.view = view
		for hex: float in [45.0, 90.0]:
			map.camera.hex_size = hex
			var center := MapLayout.center_of("-3,0", map.camera)
			var at := center + MapWarArt.repair_offset(count) * hex
			var reach := MapWarArt.repair_size(hex, count) + hex * MapView.DISC_RADIUS
			for marker in MapMarkers.for_view(view):
				var gap := at.distance_to(MapView.disc_center(marker, map.camera))
				# Rims that touch by a pixel or so are allowed in a crowded hex.
				assert_gt(gap, reach - hex * 0.03, "%d discs at hex %.0f" % [count, hex])


## In a crowded hex the pause badge of every stopped unit, in either row of discs, is drawn over the
## repair badge and leaves the middle of it showing, so both can be read.
func test_pause_badges_are_not_hidden_by_the_repair_badge() -> void:
	for count in range(MapMarkers.DISCS_PER_ROW + 1, MapMarkers.MAX_DISCS + 1):
		var view := _view()
		for index in count:
			var unit := _unit("s%d" % index, "-3,0")
			unit.travel = _travel(true)
			view.own_units.append(unit)
		view.own_units[0].repair_space = "-3,0"
		var drawn := await _drawn(view)
		var badge_at := drawn.find("repair -3,0")
		assert_gte(badge_at, 0)
		assert_gt(drawn.find("pause"), badge_at, "%d discs: pauses over the badge" % count)
		var map: MapView = autofree(MapView.new())
		map.size = SIZE
		map.view = view
		for hex: float in [45.0, 90.0]:
			map.camera.hex_size = hex
			var center := MapLayout.center_of("-3,0", map.camera)
			var at := center + MapWarArt.repair_offset(count) * hex
			for marker in MapMarkers.for_view(view):
				var pause := MapView.disc_center(marker, map.camera) + Vector2(0.2, -0.2) * hex
				var reach := maxf(hex * 0.13, 4.0) + 1.0
				assert_gt(at.distance_to(pause), reach, "%d discs at hex %.0f" % [count, hex])


func _is_repair(mark: String) -> bool:
	return mark.begins_with("repair ")


## A stopped Builder or bearer has a pause badge and a walking one has none.
func test_map_marks_only_stopped_walkers() -> void:
	var view := _view()
	var walker := _unit("b", "-2,0")
	walker.kind = "builder"
	walker.travel = _travel(false)
	view.own_units = [walker]
	assert_does_not_have(await _drawn(view), "pause")
	walker.travel = _travel(true)
	var bearer := GameView.OwnBearer.new()
	bearer.state = "outbound"
	bearer.travel = _travel(true)
	view.own_bearers = [bearer]
	var drawn := await _drawn(view)
	assert_eq(drawn.count("pause") % 2, 0, "the Builder and the bearer")
	assert_gt(drawn.count("pause"), 0)


## A stopped Builder or bearer has no progress dot, which would move with the clock; a walking one
## of either kind has one.
func test_map_shows_progress_only_for_walking_units_and_bearers() -> void:
	for waiting: bool in [false, true]:
		var view := _view()
		var walker := _unit("b", "-2,0")
		walker.kind = "builder"
		walker.travel = _travel(waiting)
		view.own_units = [walker]
		assert_eq((await _drawn(view)).has("progress"), not waiting, "Builder %s" % waiting)
		view.own_units = []
		var bearer := GameView.OwnBearer.new()
		bearer.state = "outbound"
		bearer.travel = _travel(waiting)
		view.own_bearers = [bearer]
		assert_eq((await _drawn(view)).has("progress"), not waiting, "bearer %s" % waiting)


## A bearer that a fight stopped stays in the space it left after its arrival time has passed.
func test_stopped_bearer_stays_in_its_space() -> void:
	var travel := _travel(true)
	assert_eq(MapLayout.space_of(travel, travel.arrives_at + HOUR_MS), travel.from_space)
	travel.waiting = false
	assert_eq(MapLayout.space_of(travel, travel.arrives_at + HOUR_MS), travel.to_space)


## Lost bearers are grey dots in the same row as the ones at home, after them, and the row is
## centred as one (#449). The time under them is drawn and stays on the map at either edge.
func test_lost_bearers_share_the_row_of_those_at_home() -> void:
	var view := _view()
	var home := GameView.OwnBearer.new()
	home.state = "at_hold"
	view.own_bearers = [_lost(HOUR_MS), home, _lost(HOUR_MS)]
	var drawn := await _drawn(view)
	# The map may draw more than once, so only the first drawing's row is read.
	assert_eq(drawn.filter(_is_bearer_dot).slice(0, 3), ["home", "lost", "lost"])
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	var hex := map.camera.hex_size
	var positions := map.idle_bearer_positions(map.camera, hex)
	assert_eq(positions.size(), 3)
	for index in 3:
		var from_center := positions[index] - MapLayout.center_of("-3,0", map.camera)
		var expected := Vector2((index - 1) * MapView.IDLE_BEARER_STEP, MapView.IDLE_BEARER_Y)
		assert_almost_eq(from_center / hex, expected, Vector2(0.01, 0.01), "dot %d" % index)
	assert_eq(MapWarArt.text_center_inside(5.0, 60.0, SIZE.x), 33.0)
	assert_eq(MapWarArt.text_center_inside(SIZE.x, 60.0, SIZE.x), SIZE.x - 33.0)
	assert_eq(MapWarArt.text_center_inside(100.0, 60.0, SIZE.x), 100.0)
	assert_has(drawn, "lost text")


## In a full hold of wounded Soldiers, the bearer dots are clear of every disc's health boxes and
## above the return time, and they are drawn after the discs so nothing hides them.
func test_bearer_dots_stay_visible_in_a_full_hold() -> void:
	var view := _view()
	for index in 6:
		view.own_units.append(_unit("s%d" % index, "-3,0", 1))
	view.own_bearers = [_lost(HOUR_MS), _lost(HOUR_MS)]
	var drawn := await _drawn(view)
	assert_gt(drawn.find("lost"), drawn.find("health s5"), "dots after the discs")
	var map: MapView = autofree(MapView.new())
	map.size = SIZE
	map.view = view
	for hex: float in [MapView.DETAIL_MIN_SIZE, 23.0, 40.0, 90.0]:
		map.camera.hex_size = hex
		var center := MapLayout.center_of("-3,0", map.camera)
		var reach := MapView.IDLE_BEARER_RADIUS * hex
		for at in map.idle_bearer_positions(map.camera, hex):
			var dot := Rect2(at - Vector2(reach, reach), Vector2(reach, reach) * 2.0)
			for marker in MapMarkers.for_view(view):
				var disc := MapView.disc_center(marker, map.camera)
				var frame := MapWarArt.health_frame(disc, hex, marker.unit.max_health)
				assert_false(frame.intersects(dot), "%s at hex %.0f" % [marker.unit.id, hex])
			var digits := MapWarArt.lost_text_size(hex) * 0.75
			var baseline := MapWarArt.lost_text_baseline(hex, dot.end.y - center.y)
			var text_top := center.y + baseline - digits
			assert_lte(dot.end.y, text_top, "return time at hex %.0f" % hex)


## A lost bearer is a grey dot at the hold with the time until it is back, and no time when the
## server names none. It is not counted as waiting at the hold.
func test_lost_bearer_shows_time_only_when_sent() -> void:
	var view := _view()
	view.own_bearers = [_lost(HOUR_MS + 62000)]
	assert_has(await _drawn(view), "lost")
	assert_eq(MapMarkers.lost_bearer_text(view, 0), "back 1 h 2 min")
	view.own_bearers = [_lost(-1)]
	assert_eq(MapMarkers.lost_bearer_text(view, 0), "")
	assert_has(await _drawn(view), "lost")
	assert_eq(BearerSummary.at_hold_count(view), 0)


## The time until a lost bearer is back is in whole minutes, rounded up, and never below one (#461).
func test_lost_bearer_time_is_whole_minutes_rounded_up() -> void:
	var view := _view()
	var rows: Dictionary[int, String] = {
		-5000: "back 1 min",
		1: "back 1 min",
		30_000: "back 1 min",
		60_000: "back 1 min",
		60_001: "back 2 min",
		HOUR_MS - 1: "back 1 h",
		24 * HOUR_MS: "back 24 h",
	}
	for left: int in rows:
		view.own_bearers = [_lost(10_000_000 + left)]
		assert_eq(MapMarkers.lost_bearer_text(view, 10_000_000), rows[left], "%d ms" % left)


func _is_bearer_dot(mark: String) -> bool:
	return mark == "home" or mark == "lost"


## Selecting a fighting Soldier says so with its health, a wounded one that it is wounded, and both
## that it is not patrolling; an unhurt one says neither.
func test_prompt_says_fighting_and_wounded() -> void:
	var view := _view()
	view.own_units = [
		_unit("f", "-2,0", 2, true),
		_unit("w", "-1,0", 1),
		_unit("ok", "0,0"),
	]
	var draft := OrderDraft.new()
	draft.choose("f")
	assert_eq(
		draft.prompt(view),
		"Sld at -2,0: fighting. Health 2 of 2, not patrolling.\nTap where to go after the fight",
	)
	draft.destination = "0,0"
	assert_eq(draft.prompt(view), "Send Sld to 0,0 after the fight?")
	draft.choose("w")
	assert_eq(
		draft.prompt(view),
		"Sld at -1,0: wounded. Health 1 of 2, not patrolling.\nTap a destination",
	)
	draft.choose("ok")
	assert_eq(draft.prompt(view), "Sld at 0,0: tap a destination")


## A repairing Builder's row names the space and counts the time left down; a stopped one says so.
func test_prompt_says_repairing_and_stopped() -> void:
	var view := _view()
	var builder := _unit("b", "-2,0", -1)
	builder.kind = "builder"
	builder.repair_space = "-1,0"
	builder.repair_done_at = 2 * HOUR_MS
	view.own_units = [builder]
	var draft := OrderDraft.new()
	draft.choose("b")
	var expected := "Bld at -2,0: repairing -1,0, 1:00:00 left.\nTap a destination"
	assert_eq(draft.prompt(view, HOUR_MS), expected)
	var bar: OrderBar = autofree(OrderBar.new())
	bar.show_draft(draft, view)
	bar.update_prompt(draft, view, HOUR_MS + 1000)
	assert_string_contains(bar.prompt_text(), "0:59:59 left")
	builder.repair_space = ""
	builder.travel = _travel(true)
	assert_eq(draft.prompt(view), "Bld at -2,0: stopped by a fight.\nTap a destination")


## The golden views the server test writes are read for the fields this issue shows: damaged
## spaces, a Soldier's health and full health, a fighting raider, a Builder's repair, a lost
## bearer's return, a stopped bearer and the seat's own losses alone.
func test_view_war_fields() -> void:
	var view := GameView.parse(_golden("view_seat0.json"))
	assert_not_null(view)
	assert_eq(view.damaged, ["-2,0", "0,1"] as Array[String])
	var soldier := view.own_units[1]
	assert_eq([soldier.health, soldier.max_health, soldier.fighting], [2, 2, false])
	var builder := view.own_units[2]
	assert_eq([builder.repair_space, builder.repair_done_at], ["0,1", 3605000])
	var wounded := view.ally_units[0]
	for ally in view.ally_units:
		if ally.space == "2,-2":
			wounded = ally
	assert_eq([wounded.health, wounded.max_health, wounded.fighting], [1, 2, true])
	var raider := view.enemies[0]
	assert_eq([raider.health, raider.max_health, raider.fighting], [1, 1, true])
	assert_eq(view.own_bearers[2].returns_at, 86405000)
	assert_eq(view.losses.size(), 3, "seat 1's loss is not sent to seat 0")
	var bearer := view.losses[0]
	assert_eq([bearer.kind, bearer.space, bearer.lost_at], ["bearer", "", 2500])
	var first := view.losses[1]
	assert_eq([first.kind, first.space, first.lost_at], ["soldier", "1,-1", 3000])
	assert_eq(view.losses[2].kind, "builder")
	var other := GameView.parse(_golden("view_seat1.json"))
	assert_not_null(other)
	assert_eq(other.damaged, view.damaged, "the same for every seat")
	var stopped := other.others.filter(
		func(entry: GameView.OtherBearer) -> bool: return entry.travel.waiting
	)
	assert_eq(stopped.size(), 1)


## A view with health but no full health, a repair without a time, or a waiting mark that is not a
## true or false is refused.
func test_parser_refuses_half_sent_fields() -> void:
	var text := FileAccess.get_file_as_string("res://tests/contract/view_seat0.json")
	var soldier_index := 1
	for case: Array in [["maxHealth", null], ["health", "2"], ["fighting", 1]]:
		var body: Dictionary = JSON.parse_string(text)
		var units: Dictionary = body["units"]
		var own: Array = units["own"]
		var soldier: Dictionary = own[soldier_index]
		soldier[case[0]] = case[1]
		assert_null(GameView.parse(body), "%s = %s" % case)
	var repair_body: Dictionary = JSON.parse_string(text)
	var repair_units: Dictionary = repair_body["units"]
	var list: Array = repair_units["own"]
	var builder: Dictionary = list[2]
	builder["repair"] = { "space": "0,1" }
	assert_null(GameView.parse(repair_body), "repair without doneAt")
