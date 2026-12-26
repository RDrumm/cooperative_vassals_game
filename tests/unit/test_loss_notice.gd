extends GutTest
## Covers the loss notice (#421): the newest unseen loss is named with unit, space and time, "Show"
## only moves the map there (#447), the cross marks it seen, and a seen one does not come back, also
## after the screen is opened again or a later view still lists it.

const STORE_PATH := "user://test_loss_notice.json"
const SEEN_PATH := "user://test_loss_notice_seen.json"
const GOLDEN := "res://tests/contract/view_seat0.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	DirAccess.remove_absolute(SEEN_PATH)


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(SEEN_PATH)


func _view_result(revision: int) -> ApiResult:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	body["revision"] = revision
	return ApiResult.success(200, body)


## A screen on the golden view, which lists a Soldier lost at 1,-1 and a later Builder lost at 0,1.
func _screen(api: FakeApiClient) -> GameScreen:
	api.queue(_view_result(1))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	screen.loss_seen = SeenIds.new(SEEN_PATH, "acc-1", "g1")
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _notice(screen: GameScreen) -> LossNotice:
	return screen.find_children("*", "PanelContainer", true, false).filter(
		func(node: Node) -> bool: return node is LossNotice
	)[0]


func _map(screen: GameScreen) -> MapView:
	return screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapView
	)[0]


## The newest loss shows first with how many wait; Show outlines its space and leaves the notice as
## it was, also for a screen opened again (#447).
func test_show_moves_the_map_and_keeps_the_notice() -> void:
	var screen := await _screen(FakeApiClient.new())
	var notice := _notice(screen)
	var newest := "Builder lost at 0,1\ngame time 0:00:04  (1 of 2)"
	assert_true(notice.visible)
	assert_eq(notice.text(), newest)
	notice.show_button().pressed.emit()
	assert_eq(_map(screen).highlight_space, "0,1")
	assert_true(notice.visible)
	assert_eq(notice.text(), newest)
	var again := await _screen(FakeApiClient.new())
	assert_eq(_notice(again).text(), newest)


## The cross clears the shown loss and moves on to the next one, and cleared losses stay cleared on
## a new screen.
func test_the_cross_marks_losses_seen() -> void:
	var screen := await _screen(FakeApiClient.new())
	var notice := _notice(screen)
	notice.dismiss_button().pressed.emit()
	assert_eq(notice.text(), "Soldier lost at 1,-1\ngame time 0:00:03")
	notice.dismiss_button().pressed.emit()
	assert_false(notice.visible)
	var again := await _screen(FakeApiClient.new())
	assert_false(_notice(again).visible, "seen losses do not come back")


## A loss stays while its cross is not pressed, also on a screen opened again.
func test_unpressed_notice_comes_back() -> void:
	var first := await _screen(FakeApiClient.new())
	assert_true(_notice(first).visible)
	var second := await _screen(FakeApiClient.new())
	assert_true(_notice(second).visible)


## Each button is big enough to touch, and the strip starts under the map's two buttons.
func test_notice_is_touch_sized_and_below_the_map_buttons() -> void:
	var screen := await _screen(FakeApiClient.new())
	var notice := _notice(screen)
	for button: Button in [notice.show_button(), notice.dismiss_button()]:
		assert_gte(button.size.x, TouchLayout.MIN_TOUCH_SIZE)
		assert_gte(button.size.y, TouchLayout.MIN_TOUCH_SIZE)
	assert_gte(notice.position.y, TouchLayout.MIN_TOUCH_SIZE)


## Another account and another game keep their own seen losses.
func test_seen_losses_are_per_account_and_game() -> void:
	var ids: Array[String] = ["a"]
	SeenIds.new(SEEN_PATH, "acc-1", "g1").add(ids)
	assert_true(SeenIds.new(SEEN_PATH, "acc-1", "g1").has("a"))
	assert_false(SeenIds.new(SEEN_PATH, "acc-2", "g1").has("a"))
	assert_false(SeenIds.new(SEEN_PATH, "acc-1", "g2").has("a"))
