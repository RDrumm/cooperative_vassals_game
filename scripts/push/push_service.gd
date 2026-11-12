class_name PushService
extends RefCounted
## The game's only view of push notifications. This is the ONLY file that knows the Android plugin
## (godot-x/firebase, Engine singleton `GodotxFirebaseMessaging`); swapping the plugin means
## changing this file and nothing else. Where the plugin is absent (desktop, tests, a build
## without it) the service is inert: `is_available()` is false and every call does nothing.
##
## Which plugin calls give the tap data and the vibrating channel is decided by the on-device
## spike (`docs/push.md`); until then `handle_tap_data()` is the single entry point for tap data.
## Remove when: the spike picks the plugin calls and `handle_tap_data()` is wired to them (#125).

signal permission_result(granted: bool)
signal token_received(device_token: String)
## A tapped "message received" notification: open the inbox of this game.
signal inbox_requested(game_id: String)

const PLUGIN_SINGLETON := "GodotxFirebaseMessaging"

var _backend: Object
## The last token the plugin gave, in memory only (never saved, printed or logged), so a sign-out
## can ask the server to forget it.
var _device_token: String = ""


## `backend` is the plugin singleton, or a test double with the same signals and methods.
func _init(p_backend: Object = null) -> void:
	_backend = p_backend
	if _backend == null:
		return
	_connect_backend("messaging_permission_granted", _on_permission_granted)
	_connect_backend("messaging_permission_denied", _on_permission_denied)
	_connect_backend("messaging_token_received", _on_token_received)


## The service for this device: backed by the plugin when it is installed, otherwise inert.
static func for_device() -> PushService:
	if Engine.has_singleton(PLUGIN_SINGLETON):
		return PushService.new(Engine.get_singleton(PLUGIN_SINGLETON))
	return PushService.new(null)


func is_available() -> bool:
	return _backend != null


## Starts the plugin (call once, after sign-in).
func start() -> void:
	_call_backend("initialize")


## Asks for the Android notification permission; the answer arrives as `permission_result`.
func request_permission() -> void:
	_call_backend("request_permission")


## Asks for the device token; it arrives as `token_received`.
func request_token() -> void:
	_call_backend("get_token")


## The device token this service last received, or "" (none yet, or deleted).
func device_token() -> String:
	return _device_token


## Forgets the device token here and asks the plugin to delete it, so this device stops receiving
## pushes for an account that is no longer signed in (#128). A no-op on the plugin side until the
## spike confirms the plugin's delete call. Remove when: the spike names the plugin's
## delete-token call and this calls it (#125).
func delete_token() -> void:
	_device_token = ""
	_call_backend("delete_token")


## Deletes the device token whenever `session` clears its identity: a sign-out, or a 401 after
## which the old credentials can no longer remove the token from the server.
func forget_token_on_clear(session: Session) -> void:
	session.identity_cleared.connect(_on_identity_cleared)


## Entry point for the data of a tapped notification. Only a well-formed "message received" tap
## raises `inbox_requested`.
func handle_tap_data(data: Dictionary) -> void:
	var game_id := PushTap.game_id_from(data)
	if not game_id.is_empty():
		inbox_requested.emit(game_id)


func _connect_backend(signal_name: String, handler: Callable) -> void:
	if _backend.has_signal(signal_name):
		_backend.connect(signal_name, handler)


func _call_backend(method: String) -> void:
	if _backend != null and _backend.has_method(method):
		_backend.call(method)


func _on_permission_granted() -> void:
	permission_result.emit(true)


func _on_permission_denied() -> void:
	permission_result.emit(false)


func _on_token_received(p_device_token: String) -> void:
	_device_token = p_device_token
	token_received.emit(p_device_token)


func _on_identity_cleared(_message: String) -> void:
	delete_token()
