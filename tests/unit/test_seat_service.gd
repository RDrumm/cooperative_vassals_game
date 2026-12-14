extends GutTest
## Covers the seat calls of GameService against the fake API clients (#304): the game list's removed
## games, starting a kick vote, saying yes, taking it back (#322) and claiming a seat with an invite
## code, each with its idempotency key (reused only on a retry), and one vote command or claim at a
## time.

const STORE_PATH := "user://test_seat_service.json"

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


func _keys(api: FakeApiClient) -> Array[String]:
	var keys: Array[String] = []
	for call in api.calls:
		var body: Dictionary = call["body"]
		keys.append(str(body.get("idempotencyKey")))
	return keys


## The game list answer carries the removed game ids, skipping entries of the wrong shape, and is
## empty when the request fails.
func test_list_games_removed() -> void:
	var api := FakeApiClient.new()
	var removed := [{ "gameId": "gone" }, { "gameId": 5 }, "x", { }]
	api.queue(ApiResult.success(200, { "games": [], "removed": removed }))
	api.queue(ApiResult.network_failure())
	var service := _service(api)
	var answer := await service.list_games()
	assert_eq(answer["removed"], ["gone"] as Array[String])
	var failed := await service.list_games()
	assert_eq(failed["removed"], [] as Array[String])
	assert_eq(GameEntry.parse_removed({ "removed": "x" }), [] as Array[String])


## Starting a vote and saying yes post to the vote routes with a 36 character key.
func test_vote_requests() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, { "voteId": "v1" }))
	api.queue(ApiResult.success(200, { "voteId": "v1" }))
	var service := _service(api)
	assert_true((await service.start_kick_vote("g1", 2)).ok)
	assert_true((await service.vote_yes("g1", "v1")).ok)
	assert_eq([api.calls[0]["method"], api.calls[0]["path"]], ["POST", "/games/g1/kick-votes"])
	assert_eq(api.calls[1]["path"], "/games/g1/kick-votes/v1/yes")
	var first: Dictionary = api.calls[0]["body"]
	assert_eq(first["targetSeat"], 2)
	for key in _keys(api):
		assert_eq(key.length(), 36)


## A vote with an unknown outcome is retried with the same key; a settled one gets a new key.
func test_vote_key_reuse() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.timeout_failure())
	api.queue(ApiResult.success(200, { "voteId": "v1" }))
	api.queue(ApiResult.failure(409, "vote_already_open", "A vote is already open."))
	var service := _service(api)
	for attempt in 3:
		await service.start_kick_vote("g1", 2)
	var keys := _keys(api)
	assert_eq(keys[1], keys[0], "the retry reuses the key")
	assert_ne(keys[2], keys[1], "a new key after success")


## An unanswered start keeps its key only while nothing settles it: a view with an open vote on the
## seat, a view with the seat frozen, or leaving the game gives the next start a new key, so the
## server cannot answer it as a repeat and open no vote. Another seat's vote settles nothing.
func test_settled_vote_start_gets_a_new_key() -> void:
	var api := FakeApiClient.new()
	for attempt in 6:
		api.queue(ApiResult.timeout_failure())
	var service := _service(api)
	var view := GameView.new()
	var vote := GameView.KickVote.new()
	vote.target = 3
	view.kick_votes.append(vote)
	await service.start_kick_vote("g1", 2)
	service.settle_vote_starts("g1", view)
	await service.start_kick_vote("g1", 2)
	vote.target = 2
	service.settle_vote_starts("g1", view)
	await service.start_kick_vote("g1", 2)
	var frozen := GameView.FrozenSeat.new()
	frozen.seat = 2
	view.kick_votes.clear()
	view.frozen_seats.append(frozen)
	service.settle_vote_starts("g1", view)
	await service.start_kick_vote("g1", 2)
	service.forget_vote_starts("g2")
	await service.start_kick_vote("g1", 2)
	service.forget_vote_starts("g1")
	await service.start_kick_vote("g1", 2)
	var keys := _keys(api)
	assert_eq(keys[1], keys[0], "another seat's vote leaves the key")
	assert_ne(keys[2], keys[1], "new after a view with the vote")
	assert_ne(keys[3], keys[2], "new after a view with the seat frozen")
	assert_eq(keys[4], keys[3], "leaving another game leaves the key")
	assert_ne(keys[5], keys[4], "new after leaving the game")


## Taking a yes back posts to the withdraw route with a key, reused only on a retry. Sending one of
## yes and withdraw drops the other's unanswered key, so the server cannot answer a later one as a
## repeat and change nothing.
func test_withdraw_keys() -> void:
	var api := FakeApiClient.new()
	for attempt in 5:
		api.queue(ApiResult.timeout_failure())
	var service := _service(api)
	await service.vote_yes("g1", "v1")
	await service.withdraw_yes("g1", "v1")
	await service.withdraw_yes("g1", "v1")
	await service.vote_yes("g1", "v1")
	await service.withdraw_yes("g1", "v1")
	assert_eq(
		[api.calls[1]["method"], api.calls[1]["path"]],
		["POST", "/games/g1/kick-votes/v1/withdraw"],
	)
	var keys := _keys(api)
	assert_eq(keys[1].length(), 36)
	assert_eq(keys[2], keys[1], "the retry reuses the key")
	assert_ne(keys[3], keys[0], "a yes after a withdraw is a new command")
	assert_ne(keys[4], keys[2], "a withdraw after a yes is a new command")


## A withdraw refused as busy sends nothing and leaves the yes that is on its way alone, so its
## retry still reuses the key.
func test_busy_withdraw_keeps_the_yes_key() -> void:
	var api := DeferredApiClient.new()
	var service := _service(api)
	var run := func() -> void: await service.vote_yes("g1", "v1")
	run.call()
	var busy := await service.withdraw_yes("g1", "v1")
	assert_eq(busy.error_code, "busy")
	api.answer(0, ApiResult.timeout_failure())
	run.call()
	assert_eq(api.calls.size(), 2)
	var first: Dictionary = api.calls[0]["body"]
	var retry: Dictionary = api.calls[1]["body"]
	assert_eq(retry["idempotencyKey"], first["idempotencyKey"])
	api.answer(1, ApiResult.success(200, { "voteId": "v1" }))


## Only one vote command is on its way at a time; the second is refused without a request.
func test_one_vote_at_a_time() -> void:
	var api := DeferredApiClient.new()
	var service := _service(api)
	var holder: Array[ApiResult] = []
	var run := func() -> void: holder.append(await service.vote_yes("g1", "v1"))
	run.call()
	var second := await service.start_kick_vote("g1", 2)
	assert_eq(second.error_code, "busy")
	assert_eq(api.calls.size(), 1)
	api.answer(0, ApiResult.success(200, { "voteId": "v1" }))
	assert_true(holder[0].ok)


## A claim posts the trimmed code; a retry of the same code in another spelling reuses the key, a
## different code does not, and a reply without a game and seat is a bad answer.
func test_claim_seat() -> void:
	var api := FakeApiClient.new()
	api.queue(ApiResult.timeout_failure())
	api.queue(ApiResult.timeout_failure())
	api.queue(ApiResult.timeout_failure())
	api.queue(ApiResult.success(200, { "gameId": "g1", "seat": 2 }))
	api.queue(ApiResult.success(200, { "seat": 2 }))
	var service := _service(api)
	await service.claim_seat("  abcd-efgh ")
	await service.claim_seat("ABCDEFGH")
	await service.claim_seat("JKMN-PQRS")
	var done := await service.claim_seat("abcd-efgh")
	var unusable := await service.claim_seat("abcd-efgh")
	assert_eq([api.calls[0]["method"], api.calls[0]["path"]], ["POST", "/claims"])
	var body: Dictionary = api.calls[0]["body"]
	assert_eq(body["code"], "abcd-efgh")
	var keys := _keys(api)
	assert_eq(keys[1], keys[0], "same code, same key")
	assert_ne(keys[2], keys[0], "another code, another key")
	assert_eq(keys[3], keys[0], "still unanswered, still the same key")
	assert_ne(keys[4], keys[3], "a new key after success")
	assert_true(done.ok)
	assert_eq(unusable.kind, ApiResult.KIND_BAD_JSON)
