class_name FakeAndroid
extends RefCounted
## Doubles for the Java objects `PushService.AndroidBridge` calls through `AndroidRuntime` and
## `JavaClassWrapper`. Their method names are Android's.


## A stand-in for an Android notification channel.
class Channel:
	extends RefCounted
	var args: Array = []
	var vibrates: bool = false

	# gdlint:ignore = function-name
	func enableVibration(on: bool) -> void:
		vibrates = on


## A stand-in for the Java classes the bridge wraps: the channel constructor and FirebaseMessaging.
class Java:
	extends RefCounted
	var wrapped: Array[String] = []
	var channel: Channel = Channel.new()
	var deleted: int = 0

	func wrap(java_class: String) -> Object:
		wrapped.append(java_class)
		return self

	# gdlint:ignore = function-name
	func NotificationChannel(channel_id: String, title: String, importance: int) -> Object:
		channel.args = [channel_id, title, importance]
		return channel

	# gdlint:ignore = function-name
	func getInstance() -> Object:
		return self

	# gdlint:ignore = function-name
	func deleteToken() -> void:
		deleted += 1


## A stand-in for the activity's intent: its flags and string extras.
class TapIntent:
	extends RefCounted
	var flags: int = 0
	var extras: Dictionary = { }

	# gdlint:ignore = function-name
	func getFlags() -> int:
		return flags

	# gdlint:ignore = function-name
	func getStringExtra(key: String) -> Variant:
		return extras.get(key)


## A stand-in for `AndroidRuntime`, the activity and the notification manager in one.
class Runtime:
	extends RefCounted
	var intent: TapIntent = TapIntent.new()
	var services: Array[String] = []
	var created: Array[Object] = []

	# gdlint:ignore = function-name
	func getActivity() -> Object:
		return self

	# gdlint:ignore = function-name
	func getIntent() -> Object:
		return intent

	# gdlint:ignore = function-name
	func getSystemService(service: String) -> Object:
		services.append(service)
		return self

	# gdlint:ignore = function-name
	func createNotificationChannel(channel: Object) -> void:
		created.append(channel)
