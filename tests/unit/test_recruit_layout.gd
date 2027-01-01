extends GutTest
## Covers where the recruit panel (#588) and what is around it lie, in screens of phone and PC
## sizes: the Train buttons stay put while units are queued, the header fits the width, the composer
## stays above an open keyboard and a strip opened over the map stays in reach.

const STORE_PATH := "user://test_recruit_layout.json"
const GOLDEN := "res://tests/contract/view_seat0.json"

var _store: SessionStore
var _api: FakeApiClient


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	_api = FakeApiClient.new()


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## The golden view with `goods` of the supply set, for example `{ "food": 10 }`.
func _golden_with(goods: Dictionary) -> Dictionary:
	var body := _golden()
	for entry: Dictionary in body["supply"]:
		if goods.has(entry["good"]):
			entry["amount"] = goods[entry["good"]]
	return body


## A golden view with `count` Scouts queued, none of them in training.
func _queued(count: int) -> Dictionary:
	var body := _golden_with({ "food": 100 })
	var queue: Array = []
	for index in count:
		queue.append({ "id": "job-%d" % index, "kind": "scout", "finishesAt": null })
	body["training"]["queue"] = queue
	return body


## A game screen whose first polls have answered with `body`.
func _screen(body: Dictionary, polls: int = 1) -> GameScreen:
	for poll in polls:
		_api.queue(ApiResult.success(200, body))
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	var session := Session.new(_api, _store)
	session.load_saved()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	# Whatever is left over must not answer a command.
	_api._queued.clear()
	return screen


## A game screen filling a viewport of `size`, with the recruit panel open.
func _recruiting(size: Vector2i, body: Dictionary) -> GameScreen:
	var viewport := SubViewport.new()
	viewport.size = size
	add_child_autofree(viewport)
	var screen := await _screen(body)
	screen.reparent(viewport, false)
	_recruit(screen)
	await wait_process_frames(4)
	return screen


## Presses "Recruit".
func _recruit(screen: GameScreen) -> void:
	screen._hold_desk.button.button_pressed = true


## On a phone and in a PC window, neither Train button moves as units are added, as one or both
## become unaffordable, as the queue fills and its scrollbar comes, or as a status line comes. The
## panel keeps its part of the screen, and the header, with "Recruit" in it, stays within the width.
func test_the_train_buttons_stay_put() -> void:
	# The longest line a training command leaves over the map.
	var lost := HoldDesk.LOST_TEXT % ApiResult.timeout_failure().error_message
	for size: Vector2i in [Vector2i(412, 915), Vector2i(360, 640), Vector2i(1152, 648)]:
		var screen := await _recruiting(size, _golden_with({ "food": 100, "gold": 100 }))
		var panel := screen._hold_desk.panel
		var soldier := panel.train_button("soldier")
		var scout := panel.train_button("scout")
		var places := [soldier.get_global_rect(), scout.get_global_rect()]
		for step: Array in [[1, 100], [3, 100], [4, 7], [5, 0], [9, 100], [10, 100], [0, 100]]:
			var body := _queued(step[0])
			for entry: Dictionary in body["supply"]:
				if entry["good"] in ["food", "gold", "wood"]:
					entry["amount"] = step[1]
			screen._on_view_changed(GameView.parse(body))
			screen._status_label.text = lost if step[0] % 2 == 1 else ""
			await wait_process_frames(4)
			assert_eq(
				[soldier.get_global_rect(), scout.get_global_rect()],
				places,
				"%s with %s" % [size, step],
			)
			assert_lte(screen._send_button.get_global_rect().end.y, float(size.y), str(size))
		assert_almost_eq(screen._below.size.y, size.y * TownDesk.RECRUIT_SHARE, 1.0, str(size))
		for control: Control in screen._hold_desk.button.get_parent().get_children():
			assert_lte(control.get_global_rect().end.x, float(size.x), "%s %s" % [size, control])
		screen._supply_button.button_pressed = true
		await wait_process_frames(4)
		assert_almost_eq(screen._below.size.y / screen._map.size.y, 0.5, 0.02, str(size))
		assert_eq(screen._lists_scroll.vertical_scroll_mode, ScrollContainer.SCROLL_MODE_AUTO)


## On a small phone the open keyboard leaves the composer above it with "Recruit" open, and closing
## it brings the panel back to its height.
func test_the_keyboard_leaves_the_composer_in_view() -> void:
	# The phone's height, then the keyboard's, both under a 24 px status bar.
	for sizes: Vector2i in [Vector2i(740, 260), Vector2i(740, 320), Vector2i(640, 280)]:
		var screen := await _recruiting(Vector2i(360, sizes.x), _golden())
		var viewport := screen.get_parent() as SubViewport
		var below := screen._below.size.y
		screen.read_keyboard_height = func() -> int: return sizes.y
		viewport.size = Vector2i(360, sizes.x - 24 - sizes.y)
		await wait_process_frames(6)
		assert_lte(
			screen._send_button.get_global_rect().end.y,
			float(viewport.size.y),
			str(sizes),
		)
		screen.read_keyboard_height = func() -> int: return 0
		viewport.size = Vector2i(360, sizes.x)
		await wait_process_frames(6)
		assert_almost_eq(screen._below.size.y, below, 1.0, str(sizes))


## A repair strip opened with "Recruit" open is whole on the map: the panel gives way, and queuing
## units still moves neither Train button.
func test_a_strip_stays_in_reach_while_recruiting() -> void:
	var body := _golden_with({ "food": 100, "gold": 100 })
	body["map"]["damaged"] = ["-3,0"]
	var screen := await _recruiting(Vector2i(360, 740), body)
	var full := screen._below.size.y
	screen._on_space_tapped("-3,0")
	await wait_process_frames(6)
	var strip := screen._repair_strip
	assert_true(strip.visible, "a damaged space")
	assert_true(screen._hold_desk.panel.visible)
	assert_lte(strip.get_global_rect().end.y, screen._map.get_global_rect().end.y)
	assert_lt(screen._below.size.y, full, "the panel gave way")
	var soldier := screen._hold_desk.panel.train_button("soldier")
	var place := soldier.get_global_rect()
	for count: int in [3, 10]:
		var queued := _queued(count)
		queued["map"]["damaged"] = ["-3,0"]
		screen._on_view_changed(GameView.parse(queued))
		await wait_process_frames(6)
		assert_eq(soldier.get_global_rect(), place, "%d queued" % count)
