extends GutTest
## Covers GameService.send_order against the fake API clients: the orders request, the idempotency
## key reused on a retry and dropped for a new destination, and one order sent at a time. The rest
## of GameService is covered in test_game_service.gd.

const STORE_PATH := "user://test_game_service_orders.json"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _service(api: ApiClient) -> GameService:
	var session := Session.new(api, _store)
	session.load_saved()
	return GameService.new(session)


## An order posts the unit, the destination and a key to the orders route.
func test_send_order_request() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "orderId": "o1", "sentAt": 5 }))
	var result := await _service(api).send_order("g1", "u1", "0,0")
	assert_true(result.ok)
	assert_eq([api.calls[0]["method"], api.calls[0]["path"]], ["POST", "/games/g1/orders"])
	var body: Dictionary = api.calls[0]["body"]
	assert_eq([body["unitId"], body["destination"]], ["u1", "0,0"])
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
		await service.send_order("g1", "u1", "0,0")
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
	await service.send_order("g1", "u1", "0,0")
	await service.send_order("g1", "u2", "0,0")
	await service.send_order("g1", "u1", "1,-1")
	await service.send_order("g1", "u1", "0,0")
	var keys := _keys(api)
	for first in keys.size():
		for second in range(first + 1, keys.size()):
			assert_ne(keys[first], keys[second], "calls %d and %d" % [first, second])


## Only one order is sent at a time; the second is refused locally and nothing more is posted.
func test_send_order_one_at_a_time() -> void:
	var api := DeferredApiClient.new()
	var service := _service(api)
	service.send_order("g1", "u1", "0,0")
	var second := await service.send_order("g1", "u2", "0,0")
	assert_eq([second.ok, second.kind], [false, ApiResult.KIND_LOCAL])
	assert_eq(api.calls.size(), 1)
	api.answer(0, ApiResult.success(200, { }))


func _keys(api: FakeApiClient) -> Array[String]:
	var keys: Array[String] = []
	for call in api.calls:
		var body: Dictionary = call["body"]
		keys.append(str(body["idempotencyKey"]))
	return keys
