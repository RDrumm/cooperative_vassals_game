extends GutTest
## Covers the selection and confirm steps of OrderDraft (tap a unit's hex, tap a destination, then
## send or cancel), the order row's texts, and GameService.send_order's idempotency keys.

const STORE_PATH := "user://test_order_draft.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _unit(id: String, kind: String, space: String) -> GameView.Unit:
	var unit := GameView.Unit.new()
	unit.id = id
	unit.kind = kind
	unit.space = space
	return unit


## Own scouts u1 and u2 and soldier u3 at a1 / a1 / hub; an ally at b2 and an enemy at b1.
func _view() -> GameView:
	var view := GameView.new()
	view.own_units = [
		_unit("u1", "scout", "a1"), _unit("u2", "scout", "a1"), _unit("u3", "soldier", "hub"),
	]
	view.ally_units = [_unit("ally", "scout", "b2")]
	var enemy := GameView.Enemy.new()
	enemy.id = "e1"
	enemy.space = "b1"
	view.enemies = [enemy]
	return view


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


## With nothing selected, only a space holding an own unit selects: allies, enemies, empty spaces,
## off-map taps and a missing view do nothing.
func test_only_own_units_can_be_selected() -> void:
	var view := _view()
	for space: String in ["b2", "b1", "c1", ""]:
		var draft := OrderDraft.new()
		draft.tap(view, space)
		assert_false(draft.is_selecting(), "'%s'" % space)
		assert_eq(draft.prompt(view), "")
	var none := OrderDraft.new()
	none.tap(null, "a1")
	assert_false(none.is_selecting())


## The first tap selects the first own unit there, the next picks a destination, a further tap
## changes it, and only then can the order be sent.
func test_select_then_destination_then_change() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "hub")
	assert_eq([draft.unit_id, draft.destination], ["u3", ""])
	assert_eq(draft.prompt(view), "Sld at hub: tap a destination")
	assert_false(draft.can_send(view))
	draft.tap(view, "b1")
	assert_eq(draft.prompt(view), "Send Sld to b1?")
	assert_true(draft.can_send(view))
	draft.tap(view, "a1")
	assert_eq([draft.unit_id, draft.destination], ["u3", "a1"], "a tap on an own unit is a space")
	assert_eq(draft.prompt(view), "Send Sld to a1?")


## Tapping the selected unit's own space asks to stop it.
func test_own_space_means_stop() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "hub")
	draft.tap(view, "hub")
	assert_eq(draft.prompt(view), "Stop Sld at hub?")
	assert_true(draft.can_send(view))


## Units of one kind sharing a space are numbered; choosing another unit forgets the destination.
func test_choose_among_units_in_one_space() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "a1")
	assert_eq(draft.prompt(view), "Sct 1 at a1: tap a destination")
	draft.tap(view, "hub")
	draft.choose("u2")
	assert_eq([draft.unit_id, draft.destination], ["u2", ""])
	assert_eq(draft.prompt(view), "Sct 2 at a1: tap a destination")


## Cancel forgets the selection and the destination.
func test_cancel() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "hub")
	draft.tap(view, "b1")
	draft.cancel()
	assert_eq([draft.unit_id, draft.destination], ["", ""])
	assert_false(draft.can_send(view))


## While an order is being sent, taps, choosing, cancelling and a view without the unit change
## nothing, and it cannot be sent a second time.
func test_locked_while_sending() -> void:
	var view := _view()
	var draft := OrderDraft.new()
	draft.tap(view, "hub")
	draft.tap(view, "b1")
	draft.sending = true
	draft.tap(view, "c1")
	draft.choose("u1")
	draft.cancel()
	draft.sync(GameView.new())
	assert_eq([draft.unit_id, draft.destination], ["u3", "b1"])
	assert_false(draft.can_send(view))


## A new view keeps the selection while it still has the unit, wherever it moved to, and drops it
## when the unit is gone.
func test_sync_with_a_new_view() -> void:
	var draft := OrderDraft.new()
	draft.tap(_view(), "hub")
	draft.tap(_view(), "b2")
	var moved := _view()
	moved.own_units[2].space = "b2"
	draft.sync(moved)
	assert_eq(draft.unit_id, "u3")
	assert_eq(draft.prompt(moved), "Stop Sld at b2?", "it reached the destination")
	draft.sync(GameView.new())
	assert_false(draft.is_selecting())


## An order posts the unit, the destination and a key to the orders route.
func test_send_order_request() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "orderId": "o1", "sentAt": 5 }))
	var result := await _service(api).send_order("g1", "u1", "hub")
	assert_true(result.ok)
	assert_eq([api.calls[0]["method"], api.calls[0]["path"]], ["POST", "/games/g1/orders"])
	var body: Dictionary = api.calls[0]["body"]
	assert_eq([body["unitId"], body["destination"]], ["u1", "hub"])
	assert_eq(str(body["idempotencyKey"]).length(), 36)


## A retry of an order with an unknown outcome reuses its key; after any answer from the server that
## settles it, the next order gets a new key.
func test_send_order_key_reuse() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.timeout_failure())
	api.queue(ApiResult.network_failure())
	api.queue(ApiResult.success(200, { }))
	api.queue(ApiResult.failure(409, "no_bearer_available", "No bearer is free."))
	api.queue(ApiResult.success(200, { }))
	var service := _service(api)
	for attempt in 5:
		await service.send_order("g1", "u1", "hub")
	var keys := _keys(api)
	assert_eq([keys[1], keys[2]], [keys[0], keys[0]], "retries reuse the key")
	assert_ne(keys[3], keys[2], "a new key after success")
	assert_ne(keys[4], keys[3], "a new key after a refusal")


## Another destination or unit gets its own key, and going back to an unanswered destination after
## ordering the unit elsewhere is a new order, so the server cannot answer it as a repeat.
func test_send_order_new_destination_forgets_the_old_key() -> void:
	var api := FakeApiClient.new()
	for attempt in 4:
		api.queue(ApiResult.timeout_failure())
	var service := _service(api)
	await service.send_order("g1", "u1", "hub")
	await service.send_order("g1", "u2", "hub")
	await service.send_order("g1", "u1", "b2")
	await service.send_order("g1", "u1", "hub")
	var keys := _keys(api)
	for first in keys.size():
		for second in range(first + 1, keys.size()):
			assert_ne(keys[first], keys[second], "calls %d and %d" % [first, second])


## Only one order is sent at a time; the second is refused locally and nothing more is posted.
func test_send_order_one_at_a_time() -> void:
	var api := DeferredApiClient.new()
	var service := _service(api)
	service.send_order("g1", "u1", "hub")
	var second := await service.send_order("g1", "u2", "hub")
	assert_eq([second.ok, second.kind], [false, ApiResult.KIND_LOCAL])
	assert_eq(api.calls.size(), 1)
	api.answer(0, ApiResult.success(200, { }))


func _keys(api: FakeApiClient) -> Array[String]:
	var keys: Array[String] = []
	for call in api.calls:
		var body: Dictionary = call["body"]
		keys.append(str(body["idempotencyKey"]))
	return keys
