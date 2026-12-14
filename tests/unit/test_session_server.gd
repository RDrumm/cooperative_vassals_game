extends GutTest
## Covers #61: the saved identity remembers the server it was created against. A build pointing at
## another server sees "no account" (first run, nothing sent) and keeps the file until a new account
## replaces it; an identity saved before #61 is adopted for the current server and stamped.

const MainScript := preload("res://scripts/main.gd")
const STORE_PATH := "user://test_session_server.json"
const LOCAL_URL := "http://127.0.0.1:3000"
const HOSTED_URL := "https://game.example.com"

var _api: FakeApiClient


func before_each() -> void:
	_api = FakeApiClient.new()
	DirAccess.remove_absolute(STORE_PATH)


func after_each() -> void:
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _store(url: String) -> SessionStore:
	return SessionStore.new(url, STORE_PATH)


func _write_raw(content: String) -> void:
	var file := FileAccess.open(STORE_PATH, FileAccess.WRITE)
	file.store_string(content)
	file.close()


func _saved_file() -> Dictionary:
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(STORE_PATH))
	assert_true(parsed is Dictionary, "the saved file is a JSON object")
	if not parsed is Dictionary:
		return { }
	var data: Dictionary = parsed
	return data


## Writing records the build's server URL next to the account, so a later read can check it.
func test_write_records_the_server_url() -> void:
	assert_true(_store(LOCAL_URL).write("id-1", "tok-1"))
	assert_eq(_saved_file(), { "account_id": "id-1", "token": "tok-1", "server_url": LOCAL_URL })


## The same server reads the identity back; another server reads "no account" and the file is left
## untouched, so switching back before registering again still finds the old account.
func test_other_server_reads_as_no_account_and_keeps_the_file() -> void:
	_store(LOCAL_URL).write("id-1", "tok-1")
	assert_eq(_store(LOCAL_URL).read(), { "account_id": "id-1", "token": "tok-1" })
	assert_true(_store(HOSTED_URL).read().is_empty(), "another server sees no account")
	assert_eq(_saved_file()["server_url"], LOCAL_URL, "the old identity is not overwritten by a read")
	assert_eq(_store(LOCAL_URL).read(), { "account_id": "id-1", "token": "tok-1" })


## Surrounding spaces and trailing slashes do not make a different server; anything else does.
func test_same_server_ignores_trailing_slash_only() -> void:
	assert_true(SessionStore.same_server(LOCAL_URL, LOCAL_URL + "/"))
	assert_true(SessionStore.same_server(" " + LOCAL_URL + "// ", LOCAL_URL))
	assert_false(SessionStore.same_server(LOCAL_URL, "http://127.0.0.1:3001"))
	assert_false(SessionStore.same_server(LOCAL_URL, "https://127.0.0.1:3000"))
	assert_false(SessionStore.same_server(LOCAL_URL, HOSTED_URL))
	_store(LOCAL_URL + "/").write("id-1", "tok-1")
	assert_false(_store(LOCAL_URL).read().is_empty(), "a trailing slash still matches on read")


## A `server_url` that is not a string is unusable and reads as no account, never as adopted.
func test_non_string_server_url_is_no_account() -> void:
	_write_raw('{"account_id": "id-1", "token": "tok-1", "server_url": 5}')
	assert_true(_store(LOCAL_URL).read().is_empty())
	_write_raw('{"account_id": "id-1", "token": "tok-1", "server_url": null}')
	assert_true(_store(LOCAL_URL).read().is_empty())


## An identity saved before #61 (no `server_url`) is adopted for this build's server and stamped,
## so a later build pointing elsewhere no longer accepts it (the compatibility shim).
func test_identity_saved_before_61_is_adopted_and_stamped() -> void:
	_write_raw('{"account_id": "id-old", "token": "tok-old"}')
	assert_eq(_store(LOCAL_URL).read(), { "account_id": "id-old", "token": "tok-old" })
	assert_eq(_saved_file()["server_url"], LOCAL_URL, "the adopted identity is stamped")
	assert_true(_store(HOSTED_URL).read().is_empty(), "after stamping, another server sees no account")


## End to end through `Session`: on another server the app is unregistered and sends nothing; the
## new first run replaces the old identity, so the old server then sees no account either.
func test_session_on_another_server_starts_fresh_and_replaces() -> void:
	_store(LOCAL_URL).write("id-local", "tok-local")
	var session := Session.new(_api, _store(HOSTED_URL))
	session.load_saved()
	assert_false(session.is_registered(), "first run is shown again")
	var refused := await session.request("GET", "/games")
	assert_eq(refused.error_code, "not_registered")
	assert_eq(_api.calls.size(), 0, "the unknown token is never sent")

	_api.queue(ApiResult.success(201, { "account_id": "id-hosted", "token": "tok-hosted" }))
	assert_true((await session.register("Alice")).ok)
	assert_eq(_saved_file()["server_url"], HOSTED_URL)
	assert_eq(_saved_file()["account_id"], "id-hosted")
	assert_true(_store(LOCAL_URL).read().is_empty(), "the old identity was replaced")


## `Main` gives the store the build's resolved server URL, so the check above runs in the app.
func test_main_passes_the_server_url_to_the_store() -> void:
	var source := FileAccess.get_file_as_string("res://scripts/main.gd")
	assert_true(source.contains("var url := ServerConfig.resolve()"))
	assert_true(source.contains("Session.new(client, _new_store(url))"))
	var main: MainScript = autofree(MainScript.new())
	var store := main._new_store(HOSTED_URL)
	assert_eq(store.server_url, HOSTED_URL)
	assert_eq(store.path, SessionStore.DEFAULT_PATH, "the app saves to the real identity file")
