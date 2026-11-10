class_name DeviceRegistration
extends RefCounted
## Tells the server this device's push token, for the signed-in account (`POST /devices`). The
## token is a secret: it is sent only to the server and never printed or logged here.

const PLATFORM := "android"


## Registers `device_token`. Nothing is sent for an empty token. Returns the server result.
static func register(session: Session, device_token: String) -> ApiResult:
	if device_token.is_empty():
		return ApiResult.failure(0, "no_token", "There is no device token.", ApiResult.KIND_LOCAL)
	return await session.request("POST", "/devices", { "token": device_token, "platform": PLATFORM })
