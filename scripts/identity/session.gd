class_name Session
extends RefCounted
## The signed-in identity: registers on first run, sends authenticated requests, and signs the
## player out (never silently re-registering) when the server rejects the token.

signal identity_cleared(message: String)

const REJECTED_MESSAGE := (
	"The server no longer accepts the account on this device. "
	+ "Enter a name to start a new profile."
)
const SIGNED_OUT_MESSAGE := "You signed out. Enter a name to start a new profile."

var account_id: String = ""
var token: String = ""

var _api: ApiClient
var _store: SessionStore
var _registering: bool = false


func _init(p_api: ApiClient, p_store: SessionStore) -> void:
	_api = p_api
	_store = p_store


## Loads the saved identity, if there is a usable one.
func load_saved() -> void:
	var saved := _store.read()
	account_id = saved.get("account_id", "")
	token = saved.get("token", "")


func is_registered() -> bool:
	return not token.is_empty()


## Registers a new account with `raw_name`, saves it, and returns the result. Nothing is sent
## when the name breaks the rules or this device is already registered.
func register(raw_name: String) -> ApiResult:
	if is_registered():
		return ApiResult.failure(0, "already_registered", "This device already has an account.")
	if _registering:
		return ApiResult.failure(0, "busy", "Registration is already in progress.")
	var name_text := NameRules.normalize(raw_name)
	if name_text.is_empty():
		return ApiResult.failure(
			0,
			"invalid_name",
			"The name must be 1 to %d characters with no control characters." % NameRules.MAX_LENGTH,
		)
	_registering = true
	var result := await _api.send("POST", "/accounts", { "name": name_text })
	_registering = false
	if not result.ok:
		return result
	return _adopt(result)


## Saves the identity from a successful registration and makes it current.
func _adopt(result: ApiResult) -> ApiResult:
	var new_id: Variant = result.body.get("account_id")
	var new_token: Variant = result.body.get("token")
	if not new_id is String or not new_token is String:
		return ApiResult.failure(result.status, "bad_response", "The server answer was unusable.")
	var id_text: String = new_id
	var token_text: String = new_token
	if not _store.write(id_text, token_text):
		return ApiResult.failure(0, "save_failed", "Could not save your account on this device.")
	account_id = id_text
	token = token_text
	return result


## Sends an authenticated request. A 401 clears the saved identity, but only if the rejected
## token is still the current one (a late answer for an old token must not sign out a new one).
func request(method: String, path: String, body: Dictionary = { }) -> ApiResult:
	if not is_registered():
		return ApiResult.failure(0, "not_registered", "No account on this device.")
	var sent_token := token
	var result := await _api.send(method, path, body, sent_token)
	if result.status == 401 and sent_token == token:
		_forget()
		identity_cleared.emit(REJECTED_MESSAGE)
	return result


## Signs out on purpose. While the credentials still work, removes this device's push token
## from the account (`DELETE /devices`, best effort: one try, never retried, the answer is
## ignored), then forgets the identity whatever happened and emits `identity_cleared`. Nothing
## is sent for an empty token or when no account is saved. Returns the DELETE result (a local
## failure when none was sent).
func sign_out(device_token: String = "") -> ApiResult:
	if not is_registered():
		return ApiResult.failure(0, "not_registered", "No account on this device.")
	var sent_token := token
	var result := ApiResult.failure(
		0, "no_token", "There is no device token.", ApiResult.KIND_LOCAL
	)
	if not device_token.is_empty():
		result = await _api.send("DELETE", "/devices", { "token": device_token }, sent_token)
	if sent_token == token:
		_forget()
		identity_cleared.emit(SIGNED_OUT_MESSAGE)
	return result


func _forget() -> void:
	if not _store.clear():
		push_warning("Could not remove the saved identity; it will be rejected again next launch.")
	account_id = ""
	token = ""
