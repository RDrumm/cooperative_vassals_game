class_name ApiResult
extends RefCounted
## The one result type for every server call. `status` is 0 when no HTTP response arrived.

var ok: bool = false
var status: int = 0
var body: Dictionary = { }
var error_code: String = ""
var error_message: String = ""


static func success(p_status: int, p_body: Dictionary) -> ApiResult:
	var result := ApiResult.new()
	result.ok = true
	result.status = p_status
	result.body = p_body
	return result


static func failure(p_status: int, p_code: String, p_message: String) -> ApiResult:
	var result := ApiResult.new()
	result.status = p_status
	result.error_code = p_code
	result.error_message = p_message
	return result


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
