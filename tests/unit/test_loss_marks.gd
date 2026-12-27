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
	var marks := RecordingMarks.new()
	marks.map = map
	map.add_child(marks)
	return marks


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


## The layer draws one stone per space with the number lost there, by the map's clock, and takes no
## input from the map.
func test_layer_draws_one_stone_per_space() -> void:
	var losses: Array[GameView.Loss] = [
		_loss("a", "soldier", "0,0"),
		_loss("b", "soldier", "0,0"),
		_loss("c", "builder", "1,0"),
	]
	var marks := _marks(_view(losses))
	await wait_process_frames(2)
	marks.drawn.clear()
	marks.queue_redraw()
	await wait_process_frames(1)
	assert_has(marks.drawn, "0,0 x2")
	assert_has(marks.drawn, "1,0 x1")
	assert_eq(marks.mouse_filter, Control.MOUSE_FILTER_IGNORE)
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


## With two rows of discs the stone moves down, clear of them, and both places are in the hex.
func test_stone_stays_inside_the_hex_and_clear_of_one_row_of_discs() -> void:
	assert_eq(MapLossMarks.offset_for(3), MapLossMarks.OFFSET)
	assert_eq(MapLossMarks.offset_for(4), MapLossMarks.CROWDED_OFFSET)
	for offset: Vector2 in [MapLossMarks.OFFSET, MapLossMarks.CROWDED_OFFSET]:
		assert_lt(absf(offset.y), 1.0 - absf(offset.x) / MapLayout.SQRT3, str(offset))
	var disc := MapMarkers.disc_offset(0, 3)
	var gap := MapLossMarks.OFFSET.distance_to(disc)
	assert_gte(gap, MapView.DISC_RADIUS + 0.17)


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


func _layer(screen: GameScreen) -> MapLossMarks:
	return screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapLossMarks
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
	assert_eq(_layer(screen).space_of_tap(_map(screen).tapped_at), "")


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
