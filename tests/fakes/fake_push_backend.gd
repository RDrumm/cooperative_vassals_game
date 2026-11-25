class_name FakePushBackend
extends Object
## Stands in for the push plugin singleton: the same signals, and methods that record their calls.

signal messaging_permission_granted
signal messaging_permission_denied
signal messaging_token_received(token: String)
signal messaging_error(message: String)
var calls: Array[String] = []


func initialize() -> void:
	calls.append("initialize")


func request_permission() -> void:
	calls.append("request_permission")


func get_token() -> void:
	calls.append("get_token")
