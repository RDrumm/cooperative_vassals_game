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
	# A lost Wagon's notice is covered in test_wagons.gd, a Builder's without a place below, a
	# disbanding in test_upkeep.gd, a raid in test_raid_damage.gd.
	var losses: Array = body["losses"]
	body["losses"] = losses.filter(
		func(loss: Dictionary) -> bool:
			var covered: bool = loss["kind"] in ["wagon", "raid"] or loss.has("disbanded")
			return not covered and (loss["kind"] != "builder" or loss["space"] != null)
	)
	return ApiResult.success(200, body)


## A screen on the golden view, which lists a bearer lost out of sight, a later Soldier lost at 1,-1
## and a later Builder lost at 0,1.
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
	var newest := "Builder lost at 0,1\ngame time 0:00:04  (1 of 3)"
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
	assert_eq(notice.text(), "Soldier lost at 1,-1\ngame time 0:00:03  (1 of 2)")
	assert_true(notice.show_button().visible)
	notice.dismiss_button().pressed.emit()
	assert_eq(notice.text(), "Bearer lost\ngame time 0:00:02")
	notice.dismiss_button().pressed.emit()
	assert_false(notice.visible)
	var again := await _screen(FakeApiClient.new())
	assert_false(_notice(again).visible, "seen losses do not come back")


## A bearer the player could not see die offers no "Show"; one seen names the space and offers it
## again (#444).
func test_bearer_notice_shows_the_place_only_when_known() -> void:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	var lost := { "unitId": "b1", "kind": "bearer", "space": null, "lostAt": 5000 }
	body["losses"] = [lost]
	var notice: LossNotice = add_child_autofree(LossNotice.new())
	notice.show_view(GameView.parse(body), SeenIds.new())
	assert_eq(notice.text(), "Bearer lost\ngame time 0:00:05")
	assert_false(notice.show_button().visible)
	lost["space"] = "0,1"
	notice.show_view(GameView.parse(body), SeenIds.new())
	assert_eq(notice.text(), "Bearer lost at 0,1\ngame time 0:00:05")
	assert_true(notice.show_button().visible)


## A Builder lost out of sight (#554) is reported without a place: no "Show" and no gravestone.
func test_builder_lost_out_of_sight_has_no_place() -> void:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	body["losses"] = [{ "unitId": "u", "kind": "builder", "space": null, "lostAt": 5000 }]
	var view := GameView.parse(body)
	var notice: LossNotice = add_child_autofree(LossNotice.new())
	notice.show_view(view, SeenIds.new())
	assert_eq(notice.text(), "Builder lost\ngame time 0:00:05")
	assert_false(notice.show_button().visible)
	assert_eq(MapLossMarks.by_space(view, 5000, SeenIds.new()), { })


## A sent message whose bearer was destroyed reads "bearer killed" (#444), a delivered one stays
## "delivered", and a mistyped flag or a unit loss without a space is refused.
func test_inbox_shows_a_killed_bearer() -> void:
	var body: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))
	var messages: Array = body["messages"]
	var first: Dictionary = messages[0]
	var second: Dictionary = messages[1]
	first["bearerKilled"] = true
	second["bearerKilled"] = true
	var view := GameView.parse(body)
	assert_eq(Inbox.sent_state(view.messages[0]), "bearer killed")
	assert_eq(Inbox.sent_state(view.messages[1]), "delivered")
	first["bearerKilled"] = "yes"
	assert_null(GameView.parse(body))
	first["bearerKilled"] = true
	for kind: String in ["soldier", "wagon"]:
		body["losses"] = [{ "unitId": "u", "kind": kind, "space": null, "lostAt": 1 }]
		assert_null(GameView.parse(body), kind)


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
