extends GutTest
## Covers GameService.send_message while a send is still unanswered. The request, its idempotency
## keys and rejections are covered in test_game_service.gd.

const STORE_PATH := "user://test_game_service_send.json"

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


## Only one message is sent at a time: a second send while the first is still unanswered is refused
## as `busy` and nothing more is posted, so a double tap cannot send twice.
func test_send_message_one_at_a_time() -> void:
	var api := DeferredApiClient.new()
	var service := _service(api)
	var answers: Array[ApiResult] = []
	# Not awaited: without the guard the second send is held too, and awaiting it would hang.
	var send := func() -> void: answers.append(await service.send_message("g1", 1, "hello"))
	send.call()
	send.call()
	assert_eq(api.calls.size(), 1, "one POST")
	assert_eq(answers.size(), 1, "the second send was answered at once")
	if answers.size() == 1:
		assert_eq([answers[0].ok, answers[0].error_code], [false, "busy"])
	for index in api.calls.size():
		api.answer(index, ApiResult.success(200, { "messageId": "m", "sentAt": 1 }))
