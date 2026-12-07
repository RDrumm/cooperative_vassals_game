extends GutTest
## Covers SessionStore and Session with fake API clients: first run, a saved identity, atomic
## saving, 401 handling, and refusing to register when already registered or a second registration
## while one is running. Also drives the first-run screen.

const STORE_PATH := "user://test_session.json"

var _api: FakeApiClient
var _store: SessionStore


func before_each() -> void:
	_api = FakeApiClient.new()
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_remove_saved_files()


func after_each() -> void:
	_remove_saved_files()


## Removes the saved identity, the temp file and the folders a save-failure test puts in their
## place. Also run before each test, so what a killed run left behind cannot break this one.
func _remove_saved_files() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	if DirAccess.dir_exists_absolute(STORE_PATH):
		DirAccess.remove_absolute(STORE_PATH + "/blocker")
		DirAccess.remove_absolute(STORE_PATH)


func _registered_result(account_id: String, token: String) -> ApiResult:
	return ApiResult.success(201, { "account_id": account_id, "token": token })


func _unauthorized_result() -> ApiResult:
	return ApiResult.from_response(
		401,
		{ "error": { "code": "unauthorized", "message": "Authentication is required." } },
	)


func _new_session() -> Session:
	return Session.new(_api, _store)


## First run: with no saved file the session is unregistered, registering posts the trimmed name
## and saves the identity so a fresh session loads it.
func test_first_run_registers_and_saves() -> void:
	var session := _new_session()
	session.load_saved()
	assert_false(session.is_registered(), "no file means unregistered")

	_api.queue(_registered_result("id-1", "tok-1"))
	var result := await session.register("  Alice ")
	assert_true(result.ok)
	assert_true(session.is_registered())
	assert_eq(_api.calls.size(), 1)
	assert_eq(_api.calls[0]["path"], "/accounts")
	assert_eq(_api.calls[0]["body"], { "name": "Alice" })
	assert_eq(_api.calls[0]["token"], "", "registration is sent without a token")

	var reloaded := _new_session()
	reloaded.load_saved()
	assert_true(reloaded.is_registered())
	assert_eq(reloaded.account_id, "id-1")
	assert_eq(reloaded.token, "tok-1")


## A bad name never reaches the server, and a server refusal leaves the device unregistered with
## nothing saved.
func test_register_failures_save_nothing() -> void:
	var session := _new_session()
	var local := await session.register("   ")
	assert_false(local.ok)
	assert_eq(local.error_code, "invalid_name")
	assert_eq(_api.calls.size(), 0, "an invalid name is not sent")

	_api.queue(
		ApiResult.from_response(
			503,
			{ "error": { "code": "registration_closed", "message": "Closed." } },
		),
	)
	var remote := await session.register("Alice")
	assert_false(remote.ok)
	assert_eq(remote.error_code, "registration_closed")
	assert_false(session.is_registered())
	assert_false(FileAccess.file_exists(STORE_PATH))


## A registered device does not register again, so a second call never creates another account.
func test_register_when_already_registered_sends_nothing() -> void:
	_store.write("id-1", "tok-1")
	var session := _new_session()
	session.load_saved()
	var result := await session.register("Alice")
	assert_false(result.ok)
	assert_eq(result.error_code, "already_registered")
	assert_eq(_api.calls.size(), 0)


## Only one registration runs at a time: a second `register` while the first is still unanswered is
## refused as `busy` and nothing more is posted, so a double tap cannot create two accounts.
func test_register_one_at_a_time() -> void:
	var api := DeferredApiClient.new()
	var session := Session.new(api, _store)
	var answers: Array[ApiResult] = []
	# Not awaited: without the guard the second call is held too, and awaiting it would hang.
	var register := func() -> void: answers.append(await session.register("Alice"))
	register.call()
	register.call()
	assert_eq(api.calls.size(), 1, "one POST")
	assert_eq(answers.size(), 1, "the second call was answered at once")
	if answers.size() == 1:
		assert_eq([answers[0].ok, answers[0].error_code], [false, "busy"])
	for index in api.calls.size():
		api.answer(index, _registered_result("id-1", "tok-1"))


## A saved identity is loaded and its token is sent as the bearer token on requests.
func test_saved_identity_is_used() -> void:
	_store.write("id-9", "tok-9")
	var session := _new_session()
	session.load_saved()
	assert_true(session.is_registered())
	_api.queue(ApiResult.success(200, { }))
	await session.request("GET", "/things")
	assert_eq(_api.calls[0]["token"], "tok-9")


## Saving goes through a temp file that is renamed over the real one: overwriting works and no
## temp file is left behind.
func test_save_overwrites_and_leaves_no_temp_file() -> void:
	assert_true(_store.write("a", "t1"))
	assert_true(_store.write("b", "t2"))
	assert_false(FileAccess.file_exists(STORE_PATH + ".tmp"), "temp file is renamed away")
	assert_eq(_store.read(), { "account_id": "b", "token": "t2" })


## When the temp file cannot be written the save fails and the saved identity is untouched, so the
## real file is never written to directly.
func test_failed_temp_write_keeps_the_old_identity() -> void:
	assert_true(_store.write("a", "t1"))
	var before := FileAccess.get_file_as_string(STORE_PATH)
	# A folder in the temp file's place makes it impossible to open.
	assert_eq(DirAccess.make_dir_absolute(STORE_PATH + ".tmp"), OK)
	assert_false(_store.write("b", "t2"))
	assert_eq(FileAccess.get_file_as_string(STORE_PATH), before)


## When the temp file cannot replace the real one the save reports failure and removes the temp
## file, so no copy of the token is left behind.
func test_failed_replace_reports_failure_and_removes_the_temp_file() -> void:
	# A non-empty folder in the real file's place cannot be renamed over.
	assert_eq(DirAccess.make_dir_recursive_absolute(STORE_PATH + "/blocker"), OK)
	assert_false(_store.write("a", "t1"))
	assert_false(FileAccess.file_exists(STORE_PATH + ".tmp"), "temp file is removed")


## Clearing reports success both when it removes a saved identity and when there was none, and
## afterwards nothing usable is left on disk.
func test_clear_reports_success() -> void:
	assert_true(_store.clear(), "nothing to clear is fine")
	_store.write("a", "t1")
	assert_true(_store.clear())
	assert_true(_store.read().is_empty())
	assert_false(FileAccess.file_exists(STORE_PATH))


## A 401 clears the saved identity and tells the player; it never re-registers by itself.
func test_unauthorized_clears_identity() -> void:
	_store.write("id-1", "tok-1")
	var session := _new_session()
	session.load_saved()
	var messages: Array[String] = []
	session.identity_cleared.connect(func(message: String) -> void: messages.append(message))

	_api.queue(_unauthorized_result())
	var result := await session.request("GET", "/things")
	assert_eq(result.status, 401)
	assert_false(session.is_registered())
	assert_false(FileAccess.file_exists(STORE_PATH), "saved identity is removed")
	assert_eq(messages.size(), 1)
	assert_false(messages[0].is_empty())
	assert_eq(_api.calls.size(), 1, "no silent re-registration")


## A 401 for a token that is no longer current (the player registered again meanwhile) must not
## sign out the new identity.
func test_stale_unauthorized_keeps_new_identity() -> void:
	_store.write("id-old", "tok-old")
	var session := _new_session()
	session.load_saved()
	# The fake answers immediately, so swap the identity while the request is "in flight" by
	# queueing a client that changes the session token when called.
	var swapping := SwappingApiClient.new(session)
	var swapped := Session.new(swapping, _store)
	swapped.load_saved()
	swapping.session = swapped
	swapping.result = _unauthorized_result()
	var cleared: Array[bool] = [false]
	swapped.identity_cleared.connect(func(_message: String) -> void: cleared[0] = true)

	await swapped.request("GET", "/things")
	assert_false(cleared[0], "the rejected token was no longer current")
	assert_eq(swapped.token, "tok-new")
	assert_eq(_store.read()["token"], "tok-new")


## A request without an account fails locally instead of sending an unauthenticated call.
func test_request_without_account_sends_nothing() -> void:
	var session := _new_session()
	var result := await session.request("GET", "/things")
	assert_eq(result.error_code, "not_registered")
	assert_eq(_api.calls.size(), 0)


## The first-run screen shows its notice, then the reason when the name is refused here or by the
## server (with the button usable again), and signals success only after a registration.
func test_first_run_screen() -> void:
	var session := _new_session()
	var screen := FirstRunScreen.new()
	screen.session = session
	screen.notice = "Signed out."
	add_child_autofree(screen)
	assert_eq(screen.status_text(), "Signed out.")
	watch_signals(screen)

	screen.set_name_text("")
	await screen.submit()
	assert_signal_not_emitted(screen, "registered")
	var refusal := "The name must be 1 to 24 characters with no control characters."
	assert_eq(screen.status_text(), refusal, "why the name was refused")
	assert_false(screen.is_busy(), "the button is usable again after a failure")

	_api.queue(ApiResult.failure(503, "registration_closed", "Registration is closed."))
	screen.set_name_text("Alice")
	await screen.submit()
	assert_signal_not_emitted(screen, "registered")
	assert_eq(screen.status_text(), "Registration is closed.", "the server's reason")
	assert_false(screen.is_busy())

	_api.queue(_registered_result("id-1", "tok-1"))
	await screen.submit()
	assert_signal_emitted(screen, "registered")
	assert_true(session.is_registered())


## Test double that swaps the session identity while a request is in flight.
class SwappingApiClient:
	extends ApiClient

	var session: Session
	var result: ApiResult

	func _init(p_session: Session) -> void:
		session = p_session

	func send(
			_method: String,
			_path: String,
			_body: Dictionary = { },
			_token: String = "",
	) -> ApiResult:
		session.token = "tok-new"
		session.account_id = "id-new"
		var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
		store.write("id-new", "tok-new")
		return result
