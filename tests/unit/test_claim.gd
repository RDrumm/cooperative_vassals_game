extends GutTest
## Covers claiming an outer town on the client (#505): the claim preview's parsing, the strip a tap
## on an own reserved town opens (cost, route, a Wagon on its way, the send button), the requests
## and their idempotency key, and the reserved seats' numbers the map writes on unclaimed towns.

const STORE_PATH := "user://test_claim.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const PREVIEW := "res://tests/contract/claim_preview.json"
## The golden map's unclaimed town, and its path in the claim calls.
const TOWN := "2,-2"
const PATH := "/games/g1/towns/2%2C-2/claim"

var _store: SessionStore


## Keeps which town numbers would be drawn.
class NumberSpy:
	extends MapView

	var drawn: Array = []

	func _draw_town_number(_at: Vector2, seat_number: int) -> void:
		drawn.append(seat_number)


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## The golden view with `TOWN` reserved for `reserved` and owned by `holder` (null: unclaimed), with
## nothing built or queued; `wagon_to` adds an own Wagon bound there.
func _body(reserved: int = 0, holder: Variant = null, wagon_to: bool = false) -> Dictionary:
	var body := _golden()
	body["builds"] = []
	body["fights"] = []
	body["buildings"] = { "own": [], "others": [] }
	var map: Dictionary = body["map"]
	var places: Dictionary = map["places"]
	var towns: Array = places["towns"]
	var town: Dictionary = towns[2]
	town["reservedFor"] = reserved
	town["seat"] = holder
	if wagon_to:
		var wagons: Dictionary = body["wagons"]
		var own: Array = wagons["own"]
		var wagon: Dictionary = (own[0] as Dictionary).duplicate(true)
		wagon["id"] = "90000000-0000-4000-8000-0000000000c1"
		var travel: Dictionary = wagon["travel"]
		travel["destination"] = TOWN
		own.append(wagon)
	return body


## `_body`, with one more lost Wagon than the golden view has.
func _with_lost_wagon() -> Dictionary:
	var body := _body()
	var losses: Array = body["losses"]
	losses.append(
		{
			"unitId": "90000000-0000-4000-8000-0000000000c1",
			"kind": "wagon",
			"space": "1,-1",
			"lostAt": 5000,
			"cargo": [{ "good": "wood", "amount": 30 }],
		}
	)
	return body


func _preview_body(on_its_way: bool = false) -> Dictionary:
	return {
		"space": TOWN,
		"cost": [{ "good": "food", "amount": 10 }, { "good": "wood", "amount": 30 }],
		"route": ["-3,0", "-2,0", "-1,0", TOWN],
		"onItsWay": on_its_way,
	}


func _open(api: FakeApiClient, body: Dictionary) -> GameScreen:
	for poll in 3:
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
	add_child_autofree(screen)
	await wait_process_frames(3)
	api.clear_queue()
	return screen


## A screen whose tap on `TOWN` was answered with `_preview_body(on_its_way)`.
func _tapped(api: FakeApiClient, on_its_way: bool = false) -> GameScreen:
	var screen := await _open(api, _body())
	api.queue(ApiResult.success(200, _preview_body(on_its_way)))
	screen._on_space_tapped(TOWN)
	await wait_process_frames(2)
	return screen


## Makes `body` the screen's view, as an accepted poll does.
func _show(screen: GameScreen, body: Dictionary) -> void:
	var view := GameView.parse(body)
	screen._poller.view = view
	screen._on_view_changed(view)


func _posts(api: FakeApiClient) -> Array:
	return api.calls.filter(func(call: Dictionary) -> bool: return call["method"] == "POST")


func _key(api: FakeApiClient) -> String:
	var body: Dictionary = _posts(api)[-1]["body"]
	return body["idempotencyKey"]


## A preview with a part missing or of the wrong shape is refused as a whole.
func test_the_preview_is_parsed_or_refused() -> void:
	var found := ClaimPreview.parse(_preview_body(true))
	assert_eq([found.space, found.on_its_way, found.route.size()], [TOWN, true, 4])
	assert_eq(SupplyPanel.cargo_text(found.cost), "Food 10, Wood 30")
	for key: String in ["space", "cost", "route", "onItsWay"]:
		var body := _preview_body()
		body.erase(key)
		assert_null(ClaimPreview.parse(body), key)
	var numbers := _preview_body()
	numbers["route"] = [1, 2]
	assert_null(ClaimPreview.parse(numbers))


## Only an unclaimed town reserved for the viewing seat can be claimed.
func test_only_an_own_reserved_unclaimed_town_is_claimable() -> void:
	assert_true(GameView.parse(_body(0)).is_claimable(TOWN))
	assert_false(GameView.parse(_body(1)).is_claimable(TOWN), "another's")
	assert_false(GameView.parse(_body(0, 0)).is_claimable(TOWN), "already claimed")
	assert_false(GameView.parse(_body()).is_claimable("-2,0"), "a starting town")
	assert_false(GameView.parse(_body()).is_claimable("1,-1"), "no town")


## A tap on an own reserved town shows the cost and dashes the route; the touch-sized button sends
## the Wagon, after which the strip says it is on its way and offers no second one.
func test_tap_shows_the_claim_and_sends_the_wagon() -> void:
	var api := FakeApiClient.new()
	var screen := await _tapped(api)
	var strip := screen._build_desk.strip
	assert_eq([api.calls[-1]["method"], api.calls[-1]["path"]], ["GET", PATH])
	assert_true(strip.visible)
	assert_string_starts_with(strip.text(), "Claim Thistlecombe")
	assert_string_contains(strip.text(), "Costs Food 10, Wood 30")
	assert_string_contains(strip.text(), BuildingStrip.CARRIES_TEXT)
	var route := screen._build_desk.map_buildings.claim_route
	assert_eq(route, ["-3,0", "-2,0", "-1,0", TOWN] as Array[String])
	assert_eq(_posts(api), [], "nothing is sent by looking")
	var button := strip.action_button()
	assert_true(button.visible)
	assert_eq(button.text, BuildingStrip.SEND_TEXT)
	assert_gte(button.custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE)
	api.queue(ApiResult.success(200, { "space": TOWN }))
	# The poll that follows the send gets no answer, so the view stays the one from before it.
	api.queue(ApiResult.network_failure())
	button.pressed.emit()
	await wait_process_frames(2)
	assert_eq(_posts(api).size(), 1)
	assert_eq(_posts(api)[0]["path"], PATH)
	assert_eq((_posts(api)[0]["body"] as Dictionary).keys(), ["idempotencyKey"])
	assert_eq(screen._status_label.text, BuildDesk.WAGON_SENT_TEXT % "Thistlecombe")
	assert_string_contains(strip.text(), BuildingStrip.ON_ITS_WAY_TEXT)
	assert_false(button.visible)
	assert_true(screen._build_desk.map_buildings.claim_route.is_empty(), "no whole way once sent")
	assert_false(strip.text().contains(BuildingStrip.CLAIM_ROUTE_TEXT))
	screen._build_desk.update_time(2000)
	assert_false(button.visible, "the view from before the send does not bring it back")


## A view that arrives while the send is under way, and does not show the Wagon yet, does not bring
## the button back once the send has succeeded.
func test_a_poll_during_the_send_does_not_bring_the_button_back() -> void:
	var api := DeferredApiClient.new()
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	screen._poller.stop()
	screen._poller.view = GameView.parse(_body())
	screen._build_desk.open_for(TOWN, 0)
	api.answer(api.calls.size() - 1, ApiResult.success(200, _preview_body()))
	await wait_process_frames(2)
	var strip := screen._build_desk.strip
	strip.action_button().pressed.emit()
	var sent := api.calls.size() - 1
	_show(screen, _body())
	api.answer(sent, ApiResult.success(200, { "space": TOWN }))
	await wait_process_frames(2)
	# The next frame brings the strip up to date with the view the poll left.
	screen._build_desk.update_time(2000)
	assert_string_contains(strip.text(), BuildingStrip.ON_ITS_WAY_TEXT)
	assert_false(strip.action_button().visible)


## With a Wagon already on its way there is no send button.
func test_no_send_while_a_wagon_is_on_its_way() -> void:
	var screen := await _tapped(FakeApiClient.new(), true)
	var strip := screen._build_desk.strip
	assert_string_contains(strip.text(), BuildingStrip.ON_ITS_WAY_TEXT)
	assert_false(strip.action_button().visible)
	assert_true(screen._build_desk.map_buildings.claim_route.is_empty())
	strip._on_action()
	assert_false(screen.service.claims._sending)


## The strip follows later views: no button while an own Wagon is bound there, the button again once
## that Wagon is gone, and closed once the town is claimed.
func test_the_strip_follows_the_view() -> void:
	var screen := await _tapped(FakeApiClient.new())
	var strip := screen._build_desk.strip
	_show(screen, _body(0, null, true))
	assert_string_contains(strip.text(), BuildingStrip.ON_ITS_WAY_TEXT)
	assert_false(strip.action_button().visible)
	_show(screen, _body())
	assert_true(strip.action_button().visible, "the Wagon was lost")
	_show(screen, _body(0, 0))
	assert_false(strip.visible)
	screen._build_desk.update_time(2000)
	assert_true(screen._build_desk.map_buildings.claim_route.is_empty())


## An own Wagon out of sight that is bound for the town (#586) counts as on its way: no button and
## no way drawn. One bound elsewhere does not.
func test_a_wagon_out_of_sight_is_on_its_way() -> void:
	var screen := await _tapped(FakeApiClient.new())
	var strip := screen._build_desk.strip
	var body := _body()
	var wagons: Dictionary = body["wagons"]
	var own: Array = wagons["own"]
	var away := { "id": "w-away", "away": true, "destination": "1,0", "cargo": [] }
	own.append(away)
	_show(screen, body)
	assert_true(strip.action_button().visible, "bound elsewhere")
	away["destination"] = TOWN
	_show(screen, body)
	screen._build_desk.update_time(2000)
	assert_string_contains(strip.text(), BuildingStrip.ON_ITS_WAY_TEXT)
	assert_false(strip.action_button().visible)
	assert_true(screen._build_desk.map_buildings.claim_route.is_empty())


## A tap on a town reserved for another seat asks nothing and opens nothing.
func test_another_seats_town_opens_nothing() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _body(1))
	var before := api.calls.size()
	screen._on_space_tapped(TOWN)
	await wait_process_frames(2)
	assert_eq(api.calls.size(), before)
	assert_false(screen._build_desk.strip.visible)


## A refused claim says the server's reason, with no button and no route.
func test_a_refused_claim_says_why() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _body())
	api.queue(ApiResult.failure(400, "unreachable_space", "No way there."))
	screen._on_space_tapped(TOWN)
	await wait_process_frames(2)
	var strip := screen._build_desk.strip
	assert_string_contains(strip.text(), "No way there.")
	assert_false(strip.action_button().visible)
	assert_true(screen._build_desk.map_buildings.claim_route.is_empty())


## A send with no answer keeps its key, so pressing again cannot pay twice; a view that shows what
## became of it (a Wagon on its way, the town claimed, a newly lost Wagon) drops the key.
func test_an_unanswered_send_keeps_its_key_until_a_view_settles_it() -> void:
	var settled: Array[Dictionary] = [_body(0, null, true), _body(0, 0), _with_lost_wagon()]
	for after in settled:
		var api := FakeApiClient.new()
		var session := Session.new(api, _store)
		session.load_saved()
		var service := GameService.new(session)
		var commands := service.claims
		var view := GameView.parse(_body())
		api.queue(ApiResult.timeout_failure())
		await commands.send("g1", TOWN, view)
		var first := _key(api)
		commands.settle("g1", view)
		api.queue(ApiResult.timeout_failure())
		await commands.send("g1", TOWN, view)
		assert_eq(_key(api), first, "the old loss settles nothing")
		commands.settle("g1", GameView.parse(after))
		api.queue(ApiResult.success(200, { "space": TOWN }))
		await commands.send("g1", TOWN, view)
		assert_ne(_key(api), first)


## Leaving the game forgets an unanswered send.
func test_leaving_the_game_forgets_the_key() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _body())
	var view := screen._poller.view
	api.queue(ApiResult.network_failure())
	await screen.service.claims.send("g1", TOWN, view)
	var first := _key(api)
	screen.get_parent().remove_child(screen)
	api.queue(ApiResult.network_failure())
	await screen.service.claims.send("g1", TOWN, view)
	assert_ne(_key(api), first)
	screen.free()


## An unclaimed town carries the number of the seat it is reserved for, also the viewer's own; a
## claimed one carries none, whoever owns it (#589).
func test_the_number_a_town_carries() -> void:
	assert_eq(MapMarkers.town_number(GameView.parse(_body(0)), TOWN), 0)
	assert_eq(MapMarkers.town_number(GameView.parse(_body(2)), TOWN), 2)
	assert_eq(MapMarkers.town_number(GameView.parse(_body(1, 1)), TOWN), -1)
	assert_eq(MapMarkers.town_number(GameView.parse(_body(0, 0)), TOWN), -1)
	assert_eq(MapMarkers.place_name(GameView.parse(_body(0)), TOWN), "Thistlecombe")


## The map writes those numbers while hexes are big enough to read them, and none when far out or
## for a claimed town.
func test_the_map_draws_the_town_numbers() -> void:
	var map := NumberSpy.new()
	add_child_autofree(map)
	map.view = GameView.parse(_body(2))
	map._draw_town_numbers(MapView.DETAIL_MIN_SIZE)
	assert_eq(map.drawn, [2])
	map.drawn.clear()
	map._draw_town_numbers(MapView.DETAIL_MIN_SIZE - 1.0)
	assert_eq(map.drawn, [])
	map.view = GameView.parse(_body(1, 1))
	map._draw_town_numbers(MapView.DETAIL_MIN_SIZE)
	assert_eq(map.drawn, [], "claimed: the colour is enough")
