extends GutTest
## Covers the gravestones on the map (#454): which losses get one and for how long, what the map
## layer draws, which tap belongs to a stone, what the info under it says, and on the game screen
## that closing keeps the stone, "Remove" takes it away for good, the loss notice does not, and a
## tap still selects units and destinations.

const STORE_PATH := "user://test_loss_marks.json"
const REMOVED_PATH := "user://test_loss_marks_removed.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const DAY_MS := 24 * 60 * 60 * 1000

var _store: SessionStore


## A layer that notes the stones it draws, and still draws them.
class RecordingMarks:
	extends MapLossMarks

	var drawn: Array[String] = []

	func _init(p_map: MapView, p_removed: SeenIds) -> void:
		super(p_map, p_removed)

	func _draw_stone(space: String, at: Vector2, size_px: float, count: int) -> void:
		drawn.append("%s x%d" % [space, count])
		super(space, at, size_px, count)


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	DirAccess.remove_absolute(REMOVED_PATH)


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(REMOVED_PATH)


func _loss(id: String, kind: String, space: String, lost_at: int = 0) -> GameView.Loss:
	var loss := GameView.Loss.new()
	loss.unit_id = id
	loss.kind = kind
	loss.space = space
	loss.lost_at = lost_at
	return loss


func _view(losses: Array[GameView.Loss]) -> GameView:
	var view := GameView.new()
	view.spaces.assign(["-1,0", "0,0", "1,0"])
	view.vision.assign(view.spaces)
	view.losses = losses
	return view


## A map with a clock at game time `now_ms` and a recording stone layer on it.
func _marks(view: GameView, now_ms: int = 0) -> RecordingMarks:
	var map := MapView.new()
	map.size = Vector2(360, 300)
	map.clock = ServerClock.new()
	map.clock.observe(now_ms, ServerClock.device_now_ms(), 1.0, true)
	add_child_autofree(map)
	map.view = view
	return RecordingMarks.new(map, SeenIds.new())


## Only a Soldier or Builder lost in a known space of the view gets a stone; a bearer, an unknown
## space and a removed loss do not. Several in one space are listed newest first.
func test_which_losses_get_a_stone() -> void:
	var losses: Array[GameView.Loss] = [
		_loss("old", "soldier", "0,0", 1),
		_loss("new", "builder", "0,0", 2),
		_loss("bearer", "bearer", "1,0"),
		_loss("unknown", "soldier", ""),
		_loss("elsewhere", "soldier", "9,9"),
		_loss("gone", "soldier", "-1,0"),
	]
	var gone := SeenIds.new()
	var ids: Array[String] = ["gone"]
	gone.add(ids)
	var found := MapLossMarks.by_space(_view(losses), 10, gone)
	assert_eq(found.keys(), ["0,0"])
	var here: Array = found["0,0"]
	assert_eq(here.map(func(loss: GameView.Loss) -> String: return loss.unit_id), ["new", "old"])


## A stone lasts three days of game time from its own loss, then goes by itself.
func test_stone_lasts_three_days_of_game_time() -> void:
	var losses: Array[GameView.Loss] = [_loss("u", "soldier", "0,0", 1000)]
	var view := _view(losses)
	var gone := SeenIds.new()
	assert_eq(MapLossMarks.by_space(view, 1000 + 3 * DAY_MS - 1, gone).size(), 1)
	assert_eq(MapLossMarks.by_space(view, 1000 + 3 * DAY_MS, gone).size(), 0)


## One stone is drawn per space with the number lost there, by the map's clock.
func test_layer_draws_one_stone_per_space() -> void:
	var losses: Array[GameView.Loss] = [
		_loss("a", "soldier", "0,0"),
		_loss("b", "soldier", "0,0"),
		_loss("c", "builder", "1,0"),
	]
	var marks := _marks(_view(losses))
	await wait_process_frames(2)
	marks.drawn.clear()
	marks.map.queue_redraw()
	await wait_process_frames(1)
	assert_has(marks.drawn, "0,0 x2")
	assert_has(marks.drawn, "1,0 x1")
	var late := _marks(_view(losses), 3 * DAY_MS)
	await wait_process_frames(2)
	assert_eq(late.drawn, [] as Array[String])


## A tap anywhere in the stone's hex is on it, and so is one within half a touch target of the
## stone even when the hex is small; a tap farther off is not.
func test_which_taps_are_on_a_stone() -> void:
	var losses: Array[GameView.Loss] = [_loss("a", "soldier", "0,0")]
	var marks := _marks(_view(losses))
	var camera := marks.map.camera
	camera.hex_size = 12.0
	var center := MapLayout.center_of("0,0", camera)
	assert_eq(marks.space_of_tap(center), "0,0")
	var at := marks.stone_center("0,0")
	var reach := TouchLayout.MIN_TOUCH_SIZE / 2.0
	assert_eq(marks.space_of_tap(at + Vector2(-reach + 1.0, 0)), "0,0")
	assert_eq(marks.space_of_tap(at + Vector2(-reach - 1.0, 0)), "")


## A MapView that notes the order in which stones, discs' health boxes and raiders are drawn.
class OrderedMap:
	extends MapView

	var drawn: Array[String] = []

	func _draw_health(at: Vector2, radius: float, unit: GameView.Unit) -> void:
		drawn.append("health")
		super(at, radius, unit)


## The stones are drawn before the discs, so that a wounded Soldier's health boxes lie on top.
func test_health_boxes_are_drawn_over_the_stone() -> void:
	var losses: Array[GameView.Loss] = [_loss("a", "soldier", "0,0")]
	var view := _view(losses)
	var hurt := GameView.Unit.new()
	hurt.kind = "soldier"
	hurt.space = "0,0"
	hurt.health = 1
	hurt.max_health = 2
	view.own_units = [hurt]
	var map := OrderedMap.new()
	map.size = Vector2(360, 300)
	map.clock = ServerClock.new()
	map.clock.observe(0, ServerClock.device_now_ms(), 1.0, true)
	add_child_autofree(map)
	map.view = view
	var marks := RecordingMarks.new(map, SeenIds.new())
	marks.drawn = map.drawn
	await wait_process_frames(2)
	map.drawn.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	assert_eq(map.drawn.slice(0, 2), ["0,0 x1", "health"] as Array[String], "one frame")


## How much of the stone's box lies under discs and `MapWarArt.health_frame` boxes, from 0 to 1,
## in a hex of size `radius` at the origin with `count` units, all wounded.
func _covered(count: int, radius: float) -> float:
	var offset := MapLossMarks.offset_for(count) * radius
	var half := MapLossMarks.stone_size(radius, count)
	var box := Rect2(offset - Vector2(half * 0.8, half), Vector2(half * 1.6, half * 2.0))
	var hidden := 0
	const STEPS := 20
	for x in STEPS:
		for y in STEPS:
			var point := box.position + box.size * (Vector2(x, y) + Vector2(0.5, 0.5)) / STEPS
			for index in count:
				var disc := MapMarkers.disc_offset(index, count) * radius
				var on_disc := point.distance_to(disc) <= MapView.DISC_RADIUS * radius
				if on_disc or MapWarArt.health_frame(disc, radius, 2).has_point(point):
					hidden += 1
					break
	return hidden / float(STEPS * STEPS)


## Whatever the number of wounded units, most of the stone shows beside their discs and health
## boxes, and it covers neither the intel line nor the repair badge.
func test_stone_stays_visible_and_clear_of_intel_and_repair() -> void:
	for count in MapMarkers.MAX_DISCS + 1:
		for radius: float in [20.0, 30.0, 40.0, 60.0, 90.0]:
			var where := "%d discs at %d" % [count, radius]
			var limit := 0.25 if radius >= 30.0 else 0.4
			assert_lte(_covered(count, radius), limit, where)
			var offset := MapLossMarks.offset_for(count) * radius
			var half := MapLossMarks.stone_size(radius, count)
			var box := Rect2(offset - Vector2(half * 0.8, half), Vector2(half * 1.6, half * 2.0))
			var intel: Rect2 = MapView.intel_layout(radius, "100%")["bounds"]
			assert_false(box.intersects(intel), "intel, " + where)
			var repair := MapWarArt.repair_offset(count) * radius
			var nearest := repair.clamp(box.position, box.end)
			assert_gt(repair.distance_to(nearest), MapWarArt.repair_size(radius, count), where)
			var bearer := MapView.BEARER_OFFSET * radius
			var corner := bearer.clamp(box.position, box.end)
			assert_gt(bearer.distance_to(corner), MapView.bearer_radius(radius), "bearer, " + where)


## The info names the space and each unit with its game time, and counts those past the fourth.
func test_info_says_who_and_when() -> void:
	var losses: Array = [_loss("a", "builder", "0,0", 3723000), _loss("b", "soldier", "0,0", 0)]
	var view := _view([])
	assert_eq(
		LossInfo.info_text(view, "0,0", losses),
		"Lost at 0,0\nBuilder, game time 1:02:03\nSoldier, game time 0:00:00",
	)
	for index in 4:
		losses.append(_loss(str(index), "soldier", "0,0"))
	assert_string_ends_with(LossInfo.info_text(view, "0,0", losses), "\nand 2 more")


## A screen on the golden view: a Soldier lost at 1,-1, a Builder lost at 0,1 (both empty of own
## units) and own units at 0,0, at game time 5 seconds. `extra` adds losses.
func _screen(extra: Array[Dictionary] = []) -> GameScreen:
	var api := FakeApiClient.new()
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	var listed: Array = body["losses"]
	listed.append_array(extra)
	api.queue(ApiResult.success(200, body))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	screen.loss_removed = SeenIds.new(REMOVED_PATH, "acc-1", "g1")
	screen.size = Vector2(400, 700)
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _map(screen: GameScreen) -> MapView:
	return screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapView
	)[0]


func _info(screen: GameScreen) -> LossInfo:
	return screen.find_children("*", "PanelContainer", true, false).filter(
		func(node: Node) -> bool: return node is LossInfo
	)[0]


## A mouse press and release in the middle of `space`, as a tap on the map.
func _tap(screen: GameScreen, space: String) -> void:
	var map := _map(screen)
	for pressed: bool in [true, false]:
		var event := InputEventMouseButton.new()
		event.button_index = MOUSE_BUTTON_LEFT
		event.pressed = pressed
		event.position = MapLayout.center_of(space, map.camera)
		event.device = InputEvent.DEVICE_ID_EMULATION
		map._gui_input(event)


## A tap on a stone says who and when; closing keeps the stone, and a tap elsewhere closes too.
func test_tap_opens_info_and_closing_keeps_the_stone() -> void:
	var screen := await _screen()
	var info := _info(screen)
	_tap(screen, "1,-1")
	assert_true(info.visible)
	assert_string_ends_with(info.text(), "\nSoldier, game time 0:00:03")
	info.close_button().pressed.emit()
	assert_false(info.visible)
	_tap(screen, "1,-1")
	assert_true(info.visible)
	_tap(screen, "-3,0")
	assert_false(info.visible)
	assert_eq(screen._loss_marks.space_of_tap(_map(screen).tapped_at), "")


## "Remove" takes only that stone off the map, also on a screen opened again.
func test_remove_takes_the_stone_away_for_good() -> void:
	var screen := await _screen()
	_tap(screen, "1,-1")
	_info(screen).remove_button().pressed.emit()
	assert_false(_info(screen).visible)
	_tap(screen, "1,-1")
	assert_false(_info(screen).visible)
	var again := await _screen()
	_tap(again, "1,-1")
	assert_false(_info(again).visible)
	_tap(again, "0,1")
	assert_true(_info(again).visible, "the other stone stays")


## While the loss notice is about a loss in a space, a tap on that stone opens no second box; after
## the cross it opens with "Remove" (#589).
func test_no_info_box_while_the_notice_is_about_that_space() -> void:
	var newest := { "unitId": "x", "kind": "wagon", "space": "1,-1", "lostAt": 4000, "cargo": [] }
	var screen := await _screen([newest])
	assert_eq(screen._loss_notice.shown().space, "1,-1")
	_tap(screen, "1,-1")
	assert_false(_info(screen).visible)
	_tap(screen, "0,1")
	assert_true(_info(screen).visible, "another space's stone")
	screen._loss_notice.dismiss_button().pressed.emit()
	while screen._loss_notice.visible and screen._loss_notice.shown().space == "1,-1":
		screen._loss_notice.dismiss_button().pressed.emit()
	_tap(screen, "1,-1")
	assert_true(_info(screen).visible)
	assert_true(_info(screen).remove_button().visible)


## An open box closes once the notice starts to be about a loss at its space, as a poll may bring.
## A raid notice does not close it: the box lists no raid.
func test_an_open_info_box_gives_way_to_a_new_notice() -> void:
	var screen := await _screen()
	while screen._loss_notice.visible:
		screen._loss_notice.dismiss_button().pressed.emit()
	_tap(screen, "1,-1")
	var view := screen._poller.view
	view.losses.append(_loss("raid", "raid", "1,-1", 4000))
	screen._on_view_changed(view)
	await wait_process_frames(2)
	assert_true(_info(screen).visible, "a raid is not in the box")
	view.losses.append(_loss("new", "wagon", "1,-1", 4500))
	screen._on_view_changed(view)
	await wait_process_frames(2)
	assert_false(_info(screen).visible)


## Dismissing the loss notice leaves every stone, and the info lies below the notice while it shows.
func test_notice_and_stones_are_independent() -> void:
	var screen := await _screen()
	var notice: LossNotice = screen.find_children("*", "PanelContainer", true, false).filter(
		func(node: Node) -> bool: return node is LossNotice
	)[0]
	_tap(screen, "0,1")
	await wait_process_frames(2)
	assert_gte(_info(screen).position.y, notice.position.y + notice.size.y)
	while notice.visible:
		notice.dismiss_button().pressed.emit()
	_tap(screen, "0,1")
	assert_true(_info(screen).visible)


## In a space with own units the tap still selects one and opens the info; while a destination is
## being chosen a tap on a stone's space sets the destination and opens nothing.
func test_tap_still_selects_units_and_destinations() -> void:
	var here := { "unitId": "x", "kind": "soldier", "space": "0,0", "lostAt": 1000 }
	var screen := await _screen([here])
	# The notice is about that loss until its cross, which would keep the box closed (#589).
	screen._loss_notice.dismiss_button().pressed.emit()
	_tap(screen, "0,0")
	assert_true(screen._orders.is_selecting())
	assert_true(_info(screen).visible)
	_tap(screen, "1,-1")
	assert_eq(screen._orders.destination, "1,-1")
	assert_false(_info(screen).visible)


## An open info closes by itself when the stone's three days are over.
func test_info_closes_when_the_stone_expires() -> void:
	var screen := await _screen()
	_tap(screen, "1,-1")
	screen._poller.clock.observe(3 * DAY_MS + 3000, ServerClock.device_now_ms(), 1.0, true)
	await wait_process_frames(2)
	assert_false(_info(screen).visible)


## The info's buttons are big enough to touch.
func test_info_buttons_are_touch_sized() -> void:
	var screen := await _screen()
	_tap(screen, "1,-1")
	await wait_process_frames(2)
	for button: Button in [_info(screen).remove_button(), _info(screen).close_button()]:
		assert_gte(button.size.x, TouchLayout.MIN_TOUCH_SIZE)
		assert_gte(button.size.y, TouchLayout.MIN_TOUCH_SIZE)
