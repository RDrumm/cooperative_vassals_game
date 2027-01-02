extends GutTest
## Covers GameService and ViewPoller against the fake API clients: the list and view calls, a fresh
## idempotency key per command with reuse on retry, one request in flight, dropping late answers
## after stop, never replacing a newer revision with an older one, and re-syncing the server clock.
## Orders are covered in test_game_service_orders.gd, a send while one is unanswered in
## test_game_service_send.gd.

const STORE_PATH := "user://test_game_service.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _session(api: ApiClient) -> Session:
	var session := Session.new(api, _store)
	session.load_saved()
	return session


func _poller(api: ApiClient, clock: ServerClock, device_ms: int = 0) -> ViewPoller:
	var service := GameService.new(_session(api))
	return ViewPoller.new(service, "g1", clock, func() -> int: return device_ms, 5.0)


func _unchanged_result(revision: int, server_time: int = 1000) -> ApiResult:
	var body := { "unchanged": true, "revision": revision, "serverTime": server_time }
	return ApiResult.success(200, body)


func _view_result(revision: int, server_time: int = 1000) -> ApiResult:
	return ApiResult.success(
		200,
		{
			"serverTime": server_time,
			"clockSpeed": 1.0,
			"clockPaused": false,
			"revision": revision,
			"seat": 0,
			"map": {
				"spaces": ["-3,0"],
				"terrain": { "-3,0": "open" },
				"deposits": { },
				"edges": [],
				"damaged": [],
				"damagedPlaces": [],
				"buildAreas": [],
				"places": { "market": "", "capital": [], "holds": [], "towns": [], "roadExits": [] },
			},
			"units": {
				"own": [],
				"allies": [],
				"enemies": [],
				"bearers": [],
				"others": [],
				"builders": [],
				"otherBuilders": [],
			},
			"losses": [],
			"supply": [],
			"towns": [],
			"requestChoices": [],
			"training": { "limit": 10, "units": [], "queue": [] },
			"upkeep": { "nextAt": null, "cost": [], "short": [], "arriving": [] },
			"wagons": { "own": [], "others": [] },
			"builds": [],
			"fights": [],
			"buildings": { "own": [], "others": [] },
			"vision": [],
			"intel": [],
			"sendQueue": { "limit": 10, "items": [] },
			"frozenSeats": [], "kickVotes": [], "isHost": false, "inviteCode": null,
			"messages": [],
		},
	)


func _timeout() -> ApiResult:
	return ApiResult.timeout_failure()


## The game list calls GET /games with the token and parses the entries.
func test_list_games() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "games": [{ "gameId": "g1", "seat": 0, "seatCount": 3 }] }))
	var answer := await GameService.new(_session(api)).list_games()
	var games: Array[GameEntry] = []
	games.assign(answer["games"])
	assert_eq(games.size(), 1)
	assert_eq(api.calls[0]["path"], "/games")
	assert_eq(api.calls[0]["token"], "tok-1")


## A view body that does not parse is reported as a bad-JSON failure with no view.
func test_fetch_view_rejects_unusable_body() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "oops": true }))
	var answer := await GameService.new(_session(api)).fetch_view("g1")
	assert_null(answer["view"])
	var result: ApiResult = answer["result"]
	assert_eq(result.kind, ApiResult.KIND_BAD_JSON)
	assert_eq(api.calls[0]["path"], "/games/g1/view")


## The idempotency key each recorded send carried, in order.
func _sent_keys(api: FakeApiClient) -> Array[String]:
	var keys: Array[String] = []
	for record in api.calls:
		var body: Dictionary = record["body"]
		keys.append(str(body["idempotencyKey"]))
	return keys


## A send is a POST of the recipient and text; a delivered message releases its key, so sending
## the same words again is a new command with a fresh key.
func test_send_message_keys() -> void:
	var api := FakeApiClient.new()
	var service := GameService.new(_session(api))
	api.queue(ApiResult.success(200, { "messageId": "m", "sentAt": 1 }))
	api.queue(ApiResult.success(200, { "messageId": "n", "sentAt": 2 }))
	assert_true((await service.send_message("g1", 1, "hello")).ok)
	assert_false(service.has_pending_key("g1", 1, "hello"))
	assert_true((await service.send_message("g1", 1, "hello")).ok)
	assert_eq(api.calls[0]["method"], "POST")
	assert_eq(api.calls[0]["path"], "/games/g1/messages")
	var body: Dictionary = api.calls[0]["body"]
	assert_eq(body["toSeat"], 1)
	assert_eq(body["body"], "hello")
	var keys := _sent_keys(api)
	assert_false(keys[0].is_empty())
	assert_ne(keys[1], keys[0], "fresh key")


## While a send's outcome is unknown, a retry of the same game, recipient and text reuses its key,
## and a command differing in any one of the three gets a key of its own.
func test_send_message_reuses_a_pending_key_only_for_the_same_command() -> void:
	var api := FakeApiClient.new()
	var service := GameService.new(_session(api))
	var commands: Array[Array] = [
		["g1", 1, "hello"],
		["g2", 1, "hello"],
		["g1", 2, "hello"],
		["g1", 1, "hello!"],
	]
	for round_number in 2:
		for command: Array in commands:
			api.queue(_timeout())
			var game: String = command[0]
			var seat: int = command[1]
			var text: String = command[2]
			var result := await service.send_message(game, seat, text)
			assert_eq(result.kind, ApiResult.KIND_TIMEOUT, "round %d" % round_number)
			assert_true(service.has_pending_key(game, seat, text), str(command))
	var keys := _sent_keys(api)
	assert_eq(keys.size(), 8)
	for index in commands.size():
		assert_eq(keys[index + 4], keys[index], "retry of %s" % [commands[index]])
		for other in index:
			assert_ne(keys[index], keys[other], "%s and %s" % [commands[index], commands[other]])


## A rejection by the server (4xx) means nothing was done, so the key is dropped.
func test_send_message_rejection_drops_key() -> void:
	var api := FakeApiClient.new()
	var service := GameService.new(_session(api))
	api.queue(ApiResult.failure(409, "send_queue_full", "The list is full."))
	var result := await service.send_message("g1", 2, "x")
	assert_eq(result.error_code, "send_queue_full")
	assert_false(service.has_pending_key("g1", 2, "x"))


## Only one request is in flight: a refresh while one is pending does not send a second.
func test_poller_one_request_in_flight() -> void:
	var api := DeferredApiClient.new()
	var poller := _poller(api, ServerClock.new())
	poller.start()
	poller.refresh()
	poller.refresh()
	poller.tick(100.0)
	assert_eq(api.calls.size(), 1)
	assert_true(poller.is_in_flight())
	api.answer(0, _view_result(1))
	assert_false(poller.is_in_flight())
	assert_eq(poller.view.revision, 1)


## The first tick after start refreshes at once, then ticks wait for the interval.
func test_poller_interval() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(1))
	api.queue(_view_result(2))
	var poller := _poller(api, ServerClock.new())
	poller.start()
	poller.tick(0.1)
	assert_eq(api.calls.size(), 1)
	poller.tick(4.0)
	assert_eq(api.calls.size(), 1, "not due yet")
	poller.tick(1.0)
	assert_eq(api.calls.size(), 2)
	poller.stop()
	poller.tick(100.0)
	assert_eq(api.calls.size(), 2, "stopped pollers stay quiet")


## A server `refreshIntervalMs` replaces the client default as soon as the view holding it
## arrives, and going back to null returns to the default, all without a restart.
func test_poller_follows_server_refresh_interval() -> void:
	var api := FakeApiClient.new()
	var fast := _view_result(1)
	var fast_body: Dictionary = fast.body
	fast_body["refreshIntervalMs"] = 1000
	var cleared := _view_result(2)
	var cleared_body: Dictionary = cleared.body
	cleared_body["refreshIntervalMs"] = null
	api.queue(fast)
	api.queue(_unchanged_result(1))
	api.queue(cleared)
	api.queue(_unchanged_result(2))
	var poller := _poller(api, ServerClock.new())
	assert_eq(poller.current_interval(), 5.0, "the default before any view")
	poller.start()
	poller.tick(0.1)
	assert_eq(api.calls.size(), 1)
	assert_eq(poller.current_interval(), 1.0, "the server value wins")
	poller.tick(1.0)
	assert_eq(api.calls.size(), 2, "due after one second")
	poller.refresh()
	assert_eq(poller.current_interval(), 5.0, "back to the default when the server value is null")
	poller.tick(4.0)
	assert_eq(api.calls.size(), 3, "not due after four seconds")
	poller.stop()


## An answer that arrives after stop is dropped: no view, no clock change, no signal.
func test_poller_drops_late_answer_after_stop() -> void:
	var api := DeferredApiClient.new()
	var clock := ServerClock.new()
	var poller := ViewPoller.new(GameService.new(_session(api)), "g1", clock, func() -> int: return 0)
	watch_signals(poller)
	poller.start()
	poller.refresh()
	poller.stop()
	api.answer(0, _view_result(5))
	assert_null(poller.view)
	assert_false(clock.synced)
	assert_signal_not_emitted(poller, "view_changed")


## A view with a lower revision never replaces a newer one, and does not move the clock.
func test_poller_keeps_newer_revision() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(5, 10_000))
	api.queue(_view_result(4, 99_000))
	var clock := ServerClock.new()
	var poller := _poller(api, clock, 2_000)
	await poller.refresh()
	assert_eq(poller.view.revision, 5)
	assert_eq(clock.now_ms(2_000), 10_000)
	await poller.refresh()
	assert_eq(poller.view.revision, 5)
	assert_eq(clock.now_ms(2_000), 10_000, "the older answer did not touch the clock")


## An equal revision refreshes the clock without announcing a change; a higher one announces it.
func test_poller_clock_resync_and_signal() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(2, 10_000))
	api.queue(_view_result(2, 20_000))
	api.queue(_view_result(3, 30_000))
	var clock := ServerClock.new()
	var poller := ViewPoller.new(GameService.new(_session(api)), "g1", clock, func() -> int: return 0)
	watch_signals(poller)
	await poller.refresh()
	await poller.refresh()
	assert_signal_emit_count(poller, "view_changed", 1)
	assert_eq(clock.now_ms(0), 20_000)
	await poller.refresh()
	assert_signal_emit_count(poller, "view_changed", 2)
	assert_eq(poller.view.revision, 3)


## A full view sets the clock's speed and pause, and an unchanged reply keeps them while it
## re-anchors the time.
func test_poller_applies_view_clock_speed_and_pause() -> void:
	var fast := _view_result(2, 10_000)
	var body: Dictionary = fast.body
	body["clockSpeed"] = 60.0
	var api := FakeApiClient.new()
	api.queue(fast)
	api.queue(_unchanged_result(2, 20_000))
	var clock := ServerClock.new()
	var poller := _poller(api, clock, 0)
	await poller.refresh()
	assert_eq(clock.now_ms(1_000), 10_000 + 60_000)
	await poller.refresh()
	assert_eq(clock.speed, 60.0, "the unchanged reply kept the speed")
	assert_eq(clock.now_ms(1_000), 20_000 + 60_000)
	var paused := _view_result(3, 30_000)
	var paused_body: Dictionary = paused.body
	paused_body["clockPaused"] = true
	api.queue(paused)
	await poller.refresh()
	assert_eq(clock.now_ms(5_000), 30_000, "paused: no advance")


## A failed refresh reports the failure and keeps the view already held.
func test_poller_failure_keeps_view() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(2))
	api.queue(_timeout())
	var poller := _poller(api, ServerClock.new())
	watch_signals(poller)
	await poller.refresh()
	await poller.refresh()
	assert_signal_emitted(poller, "refresh_failed")
	assert_eq(poller.view.revision, 2)


## The first request has no `since`; once a view is held the next one carries its revision.
func test_poller_sends_since_after_first_view() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(4))
	api.queue(_view_result(5))
	var poller := _poller(api, ServerClock.new())
	await poller.refresh()
	await poller.refresh()
	assert_eq(api.calls[0]["path"], "/games/g1/view")
	assert_eq(api.calls[1]["path"], "/games/g1/view?since=4")


## An "unchanged" answer keeps the held view and re-syncs the clock, accepted with no change.
func test_poller_handles_unchanged_answer() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(4, 10_000))
	api.queue(_unchanged_result(4, 20_000))
	var clock := ServerClock.new()
	var poller := _poller(api, clock, 0)
	watch_signals(poller)
	await poller.refresh()
	var held := poller.view
	await poller.refresh()
	assert_same(poller.view, held)
	assert_eq(clock.now_ms(0), 20_000)
	assert_signal_emit_count(poller, "refresh_accepted", 2)
	assert_signal_emit_count(poller, "view_changed", 1)
	assert_signal_not_emitted(poller, "refresh_failed")


## An "unchanged" answer naming another revision than asked fails and keeps the view.
func test_poller_rejects_unchanged_for_wrong_revision() -> void:
	var api := FakeApiClient.new()
	api.queue(_view_result(4))
	api.queue(_unchanged_result(9))
	var poller := _poller(api, ServerClock.new())
	watch_signals(poller)
	await poller.refresh()
	await poller.refresh()
	assert_signal_emitted(poller, "refresh_failed")
	assert_eq(poller.view.revision, 4)


## An "unchanged" answer that arrives after stop is dropped: the clock is not touched.
func test_poller_drops_late_unchanged_answer() -> void:
	var api := DeferredApiClient.new()
	var clock := ServerClock.new()
	var poller := ViewPoller.new(GameService.new(_session(api)), "g1", clock, func() -> int: return 0)
	poller.refresh()
	api.answer(0, _view_result(2, 5_000))
	poller.refresh()
	poller.stop()
	api.answer(1, _unchanged_result(2, 99_000))
	assert_eq(clock.now_ms(0), 5_000)


## Without `since` the service ignores an "unchanged" body as a view and reports it unusable.
func test_fetch_view_unchanged_body_without_since_is_unusable() -> void:
	var api := FakeApiClient.new()
	api.queue(_unchanged_result(1))
	var answer := await GameService.new(_session(api)).fetch_view("g1")
	assert_null(answer["view"])
	assert_false(answer["unchanged"])
