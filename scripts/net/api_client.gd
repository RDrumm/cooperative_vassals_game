class_name ApiClient
extends RefCounted
## Base class for talking to the server. `HttpApiClient` is the real one; tests use a fake.


## Sends one JSON request and returns its result. `token` is sent as a bearer token when not
## empty. Callers must `await` this, since the real client waits on the network.
func send(
		_method: String,
		_path: String,
		_body: Dictionary = { },
		_token: String = "",
) -> ApiResult:
	return ApiResult.failure(0, "not_implemented", "ApiClient.send is abstract.")
