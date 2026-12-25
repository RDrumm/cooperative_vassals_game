class_name PushService
extends RefCounted
## The game's only view of push notifications. This is the ONLY file that knows the Android plugin
## (godot-x/firebase, Engine singleton `GodotxFirebaseMessaging`) and the Android calls that fill
## its gaps (`AndroidBridge`); swapping the plugin means changing this file and nothing else. Where
## the plugin is absent (desktop, tests, a build without it) the service is inert: `is_available()`
## is false and every call does nothing.
##
## `start()` creates the notification channel, asks for the notification permission and reads a
## waiting tap. The device token is requested only after the permission is granted (#127), and a
## token that arrives without it is ignored.

signal permission_result(granted: bool)
signal token_received(device_token: String)
## A tapped "message received" notification: open the inbox of this game.
signal inbox_requested(game_id: String)

const PLUGIN_SINGLETON := "GodotxFirebaseMessaging"
const RUNTIME_SINGLETON := "AndroidRuntime"
## The channel the server names in every push (`server/src/push/notification.ts`).
const CHANNEL_ID := "messages"
## The channel's name in the phone's notification settings.
const CHANNEL_NAME := "Messages"

var _backend: Object
var _android: AndroidBridge
## True only between a granted permission and the next identity clear.
var _permission_granted: bool = false
## The last token the plugin gave, in memory only (never saved, printed or logged), so a sign-out
## can ask the server to forget it.
var _device_token: String = ""


## What the plugin does not do, done through Godot's `AndroidRuntime` and `JavaClassWrapper`: the
## vibrating notification channel, the data of a tapped notification and deleting the token.
## Workaround for gaps in godot-x/firebase 3.1.0. Remove when: the pinned plugin (or one that
## replaces it) does all three itself.
class AndroidBridge:
	extends RefCounted

	## `NotificationManager.IMPORTANCE_HIGH`: sound, vibration and a heads-up banner.
	const IMPORTANCE_HIGH := 4
	## `Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`: reopened from the recent apps list, which
	## hands the app the old tap again.
	const FLAG_FROM_HISTORY := 0x00100000
	## The extra FCM puts on the intent of every tapped notification.
	const MESSAGE_ID_EXTRA := "google.message_id"
	const TAP_KEYS: Array[String] = ["type", "game_id"]

	var _runtime: Object
	var _wrap: Callable
	var _handled_ids: Dictionary = { }

	## `runtime` is the `AndroidRuntime` singleton and `wrap` turns a Java class name into a class
	## object (`JavaClassWrapper.wrap`); tests pass doubles for both.
	func _init(runtime: Object, wrap: Callable) -> void:
		_runtime = runtime
		_wrap = wrap

	## Creates the channel (Android ignores a repeat and keeps the user's own settings for it).
	## False when Android refused.
	func create_channel(channel_id: String, channel_name: String) -> bool:
		var activity := _activity()
		if activity == null:
			return false
		var channel_class: Object = _wrap.call("android.app.NotificationChannel")
		if channel_class == null:
			return false
		var channel: Object = channel_class.call(
			"NotificationChannel", channel_id, channel_name, IMPORTANCE_HIGH
		)
		if channel == null:
			return false
		channel.call("enableVibration", true)
		var manager: Object = activity.call("getSystemService", "notification")
		if manager == null:
			return false
		manager.call("createNotificationChannel", channel)
		return true

	## The data of a tapped notification the app has not handled yet, or an empty dictionary. Each
	## tapped notification is returned once.
	func take_tap_data() -> Dictionary:
		var activity := _activity()
		if activity == null:
			return { }
		var intent: Object = activity.call("getIntent")
		if intent == null:
			return { }
		var flags: int = intent.call("getFlags")
		# Temporary logging. Remove when: the cause of #403 is seen on a phone (#403).
		var diag_id: Variant = intent.call("getStringExtra", MESSAGE_ID_EXTRA)
		print(
			"DIAG403 %d intent flags=0x%x has_message_id=%s already_handled=%s" % [
				Time.get_ticks_msec(),
				flags,
				diag_id is String,
				diag_id is String and _handled_ids.has(diag_id),
			]
		)
		if flags & FLAG_FROM_HISTORY != 0:
			return { }
		var message_id: Variant = intent.call("getStringExtra", MESSAGE_ID_EXTRA)
		if not message_id is String or _handled_ids.has(message_id):
			return { }
		_handled_ids[message_id] = true
		var data: Dictionary = { }
		for key: String in TAP_KEYS:
			var value: Variant = intent.call("getStringExtra", key)
			if value is String:
				data[key] = value
		return data

	## Asks Firebase to delete this device's token. Best effort: the answer is not awaited.
	func delete_token() -> void:
		var messaging_class: Object = _wrap.call("com.google.firebase.messaging.FirebaseMessaging")
		if messaging_class == null:
			return
		var messaging: Object = messaging_class.call("getInstance")
		if messaging != null:
			messaging.call("deleteToken")

	func _activity() -> Object:
		if _runtime == null:
			return null
		var activity: Object = _runtime.call("getActivity")
		return activity


## `backend` is the plugin singleton, or a test double with the same signals and methods; `android`
## is the bridge for what the plugin lacks (null off Android).
func _init(p_backend: Object = null, p_android: AndroidBridge = null) -> void:
	_backend = p_backend
	_android = p_android
	if _backend == null:
		return
	_connect_backend("messaging_permission_granted", _on_permission_granted)
	_connect_backend("messaging_permission_denied", _on_permission_denied)
	_connect_backend("messaging_token_received", _on_token_received)
	_connect_backend("messaging_error", _on_plugin_error)


## The service for this device: backed by the plugin when it is installed, otherwise inert.
static func for_device() -> PushService:
	if not Engine.has_singleton(PLUGIN_SINGLETON):
		return PushService.new(null)
	var android: AndroidBridge = null
	if Engine.has_singleton(RUNTIME_SINGLETON):
		android = AndroidBridge.new(
			Engine.get_singleton(RUNTIME_SINGLETON),
			func(java_class: String) -> Object: return JavaClassWrapper.wrap(java_class),
		)
	return PushService.new(Engine.get_singleton(PLUGIN_SINGLETON), android)


func is_available() -> bool:
	return _backend != null


## Starts push (call once an account exists): the plugin, the channel, a waiting tap, then the
## permission request. A granted permission asks for the token, which arrives as `token_received`.
func start() -> void:
	if _backend == null:
		return
	_call_backend("initialize")
	if _android != null and not _android.create_channel(CHANNEL_ID, CHANNEL_NAME):
		push_warning("Push: the notification channel could not be created.")
	check_tap()
	_call_backend("request_permission")


## Reads the data of a tapped notification, if one is waiting (call at start and on app resume).
func check_tap() -> void:
	if _android != null:
		handle_tap_data(_android.take_tap_data())


## The device token this service last received, or "" (none yet, or deleted).
func device_token() -> String:
	return _device_token


## Forgets the device token here and deletes it on the device, so this device stops receiving
## pushes for an account that is no longer signed in (#128).
func delete_token() -> void:
	_permission_granted = false
	_device_token = ""
	if _android != null:
		_android.delete_token()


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


## No `has_method` check: Godot's Android plugin singleton answers false for the plugin's Java
## methods, which would silently skip every call (found on the phone, #125).
## Remove when: a pinned Godot's `has_method` answers true for the plugin's Java methods.
func _call_backend(method: String) -> void:
	if _backend != null:
		_backend.call(method)


func _on_permission_granted() -> void:
	_permission_granted = true
	permission_result.emit(true)
	_call_backend("get_token")


func _on_permission_denied() -> void:
	_permission_granted = false
	permission_result.emit(false)


## Firebase can hand out a token by itself (a new install, a rotated token), so the permission is
## checked here too.
func _on_token_received(p_device_token: String) -> void:
	if not _permission_granted:
		return
	_device_token = p_device_token
	token_received.emit(p_device_token)


## The plugin's error text is a reason code or a Firebase message; it carries no token.
func _on_plugin_error(message: String) -> void:
	push_warning("Push: %s" % message)


func _on_identity_cleared(_message: String) -> void:
	delete_token()
