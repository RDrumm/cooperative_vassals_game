extends GutTest
## Covers how the debug "Check server" strip takes its result away (#465): the cross closes it at
## once, it also goes by itself after a while, a new run is not ended by the last one's time, and
## "Checking ..." stays until the answer arrives.

## A shortened result time, so a test does not wait the real one.
const SHORT := 0.2


func _overlay(client: ApiClient) -> ServerCheckOverlay:
	var overlay := ServerCheckOverlay.new()
	overlay.check = ServerCheck.new(client, "http://192.168.1.20:3000", "debug 0.1.0")
	add_child_autofree(overlay)
	return overlay


func _healthy() -> ApiResult:
	return ApiResult.success(200, { "status": "ok", "version": "v1" })


## The cross shows with a result and closes it at once, the strip shrinks back and the check can be
## run again.
func test_the_cross_closes_the_result() -> void:
	var client := FakeApiClient.new()
	client.queue(_healthy())
	var overlay := _overlay(client)
	await wait_process_frames(2)
	var height := overlay.size.y
	assert_false(overlay._close.visible)
	await overlay.run_check()
	await wait_process_frames(2)
	assert_true(overlay._label.visible)
	assert_true(overlay._close.visible)
	assert_eq(overlay._close.text, "✕")
	assert_gt(overlay.size.y, height)
	overlay._close.pressed.emit()
	await wait_process_frames(2)
	assert_false(overlay._label.visible)
	assert_false(overlay._close.visible)
	assert_almost_eq(overlay.size.y, height, 0.5)
	assert_false(overlay._button.disabled)
	client.queue(_healthy())
	await overlay.run_check()
	assert_true(overlay._label.visible)


## The result goes by itself after its time, which is about ten seconds.
func test_the_result_goes_by_itself() -> void:
	var client := FakeApiClient.new()
	client.queue(_healthy())
	var overlay := _overlay(client)
	assert_eq(overlay._expiry.wait_time, 10.0)
	overlay._expiry.wait_time = SHORT
	await overlay.run_check()
	assert_true(overlay._label.visible)
	await wait_seconds(SHORT * 3)
	assert_false(overlay._label.visible)
	assert_false(overlay._close.visible)


## A second run while the first result still shows stops that result's time: "Checking ..." stays
## past it, has no cross, and the new result then gets its own full time.
func test_a_new_run_is_not_ended_by_the_last_ones_time() -> void:
	var client := DeferredApiClient.new()
	var overlay := _overlay(client)
	overlay._expiry.wait_time = SHORT
	overlay.run_check()
	client.answer(0, _healthy())
	await wait_process_frames(2)
	overlay.run_check()
	await wait_seconds(SHORT * 3)
	assert_true(overlay._label.visible)
	assert_eq(overlay._label.text, "Checking ...")
	assert_false(overlay._close.visible)
	overlay._expiry.wait_time = ServerCheckOverlay.RESULT_SECONDS
	client.answer(1, _healthy())
	await wait_process_frames(2)
	assert_true(overlay._label.visible)
	assert_almost_eq(overlay._expiry.time_left, ServerCheckOverlay.RESULT_SECONDS, 1.0)
