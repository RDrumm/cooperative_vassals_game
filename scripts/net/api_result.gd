class_name ApiResult
extends RefCounted
## The one result type for every server call. `status` is 0 when no HTTP response arrived.
## `kind` says what sort of failure it was, so callers can decide whether a retry makes sense.

const KIND_NONE := ""
const KIND_NETWORK := "network"
const KIND_TIMEOUT := "timeout"
const KIND_UNAUTHORIZED := "unauthorized"
const KIND_CLIENT_ERROR := "client_error"
const KIND_SERVER_ERROR := "server_error"
const KIND_BAD_JSON := "bad_json"
## Refused before anything was sent (bad name, insecure address, nothing registered), with status 0.
## A refused redirect also has this kind, with its 3xx status: something did answer.
const KIND_LOCAL := "local"

var ok: bool = false
var status: int = 0
var body: Dictionary = { }
var kind: String = KIND_NONE
var error_code: String = ""
var error_message: String = ""


static func success(p_status: int, p_body: Dictionary) -> ApiResult:
	var result := ApiResult.new()
	result.ok = true
	result.status = p_status
	result.body = p_body
	return result


## `p_kind` defaults from the status: 401, other 4xx and 5xx get their own kinds; a status of 0
## is a local refusal.
static func failure(
		p_status: int,
		p_code: String,
		p_message: String,
		p_kind: String = "",
) -> ApiResult:
	var result := ApiResult.new()
	result.status = p_status
	result.error_code = p_code
	result.error_message = p_message
	result.kind = p_kind if not p_kind.is_empty() else kind_for_status(p_status)
	return result


static func kind_for_status(p_status: int) -> String:
	if p_status == 401:
		return KIND_UNAUTHORIZED
	if p_status >= 500:
		return KIND_SERVER_ERROR
	if p_status >= 400:
		return KIND_CLIENT_ERROR
	return KIND_LOCAL


static func network_failure() -> ApiResult:
	return failure(0, "network_error", "Could not reach the server.", KIND_NETWORK)


static func timeout_failure() -> ApiResult:
	return failure(0, "timeout", "The server took too long to answer.", KIND_TIMEOUT)


static func bad_json_failure(p_status: int) -> ApiResult:
	return failure(p_status, "bad_json", "The server answer was unusable.", KIND_BAD_JSON)


## The server error shape is `{"error": {"code": ..., "message": ...}}`.
static func from_response(p_status: int, p_body: Dictionary) -> ApiResult:
	if p_status >= 200 and p_status < 300:
		return success(p_status, p_body)
	var code := "http_%d" % p_status
	var message := "The server answered with status %d." % p_status
	var error: Variant = p_body.get("error")
	if error is Dictionary:
		var error_dict: Dictionary = error
		var server_code: Variant = error_dict.get("code")
		var server_message: Variant = error_dict.get("message")
		if server_code is String:
			code = server_code
		if server_message is String:
			message = server_message
	return failure(p_status, code, message)


## True when the same request may be repeated with the same idempotency key: the server may or
## may not have acted, and a repeat can never act twice.
func is_retryable() -> bool:
	return kind == KIND_NETWORK or kind == KIND_TIMEOUT or kind == KIND_SERVER_ERROR
