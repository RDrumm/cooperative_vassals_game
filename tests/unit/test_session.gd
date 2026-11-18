extends GutTest
## Covers NameRules, SessionStore and Session with the fake API client: first run, a saved
## identity, a corrupt file, atomic saving, and 401 handling. Also drives the first-run screen.

const STORE_PATH := "user://test_session.json"

var _api: FakeApiClient
var _store: SessionStore


func before_each() -> void:
	_api = FakeApiClient.new()
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.clear()


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _registered_result(account_id: String, token: String) -> ApiResult:
	return ApiResult.success(201, { "account_id": account_id, "token": token })


func _unauthorized_result() -> ApiResult:
	return ApiResult.from_response(
		401,
		{ "error": { "code": "unauthorized", "message": "Authentication is required." } },
	)


func _new_session() -> Session:
	return Session.new(_api, _store)


## Names are trimmed and limited to 1 to 24 characters without control characters, so the
## client rejects what the server would.
func test_name_rules() -> void:
	assert_eq(NameRules.normalize("  Alice  "), "Alice")
	assert_eq(NameRules.normalize("a".repeat(24)), "a".repeat(24))
	assert_eq(NameRules.normalize("a".repeat(25)), "")
	assert_eq(NameRules.normalize(""), "")
	assert_eq(NameRules.normalize("   "), "")
	assert_eq(NameRules.normalize("a\nb"), "")
	assert_eq(NameRules.normalize("a%cb" % 0x7f), "")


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


## A saved identity is loaded and its token is sent as the bearer token on requests.
func test_saved_identity_is_used() -> void:
	_store.write("id-9", "tok-9")
	var session := _new_session()
	session.load_saved()
	assert_true(session.is_registered())
	_api.queue(ApiResult.success(200, { }))
	await session.request("GET", "/things")
	assert_eq(_api.calls[0]["token"], "tok-9")


## A corrupt, empty or incomplete file is treated as unregistered rather than crashing.
func test_corrupt_file_is_unregistered() -> void:
	for content: String in ["{not json", "", "[]", "{\"account_id\": \"x\"}", "{\"token\": 5}"]:
		var file := FileAccess.open(STORE_PATH, FileAccess.WRITE)
		file.store_string(content)
		file.close()
		var session := _new_session()
		session.load_saved()
		assert_false(session.is_registered(), "content %s" % content)


## Saving replaces the file through a temp file that is gone afterwards, and overwriting works.
func test_save_is_atomic_and_overwrites() -> void:
	assert_true(_store.write("a", "t1"))
	assert_true(_store.write("b", "t2"))
	assert_false(FileAccess.file_exists(STORE_PATH + ".tmp"), "temp file is renamed away")
	assert_eq(_store.read(), { "account_id": "b", "token": "t2" })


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


## The first-run screen registers on submit, signals success, and shows the message on failure.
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
	assert_false(screen.status_text().is_empty())
	assert_false(screen.is_busy(), "the button is usable again after a failure")

	_api.queue(_registered_result("id-1", "tok-1"))
	screen.set_name_text("Alice")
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
