class_name BuildDesk
extends RefCounted
## What the game screen does for the build queue (#530) and buildings (#506): sends the commands of
## the queue, the `RepairStrip` and the `BuildingStrip`, asks for the route of a building before it
## is offered, and keeps the strip and the map's buildings up to date. The same strip claims an
## outer town (#505).

const SENT_TEXT := "Build queue changed."
const LOST_TEXT := "Change not sent: %s Press the button again."
const REPAIR_ADDED_TEXT := "Repair added to the queue."
const BUILDING_ADDED_TEXT := "%s added to the queue."
const SITE_REMOVED_TEXT := "Job and its build site removed."
const REMOVED_TEXT := "Removed."
const ALREADY_QUEUED_TEXT := "Already in the queue."
const WAGON_SENT_TEXT := "Wagon sent to claim the town."

## True while a command is on its way.
var sending: bool = false
var strip := BuildingStrip.new()
var map_buildings: MapBuildings

var _screen: GameScreen
## Counts the previews asked for, so an answer to an earlier one is dropped.
var _preview_request: int = 0


func _init(screen: GameScreen) -> void:
	_screen = screen
	map_buildings = MapBuildings.new(screen._map)
	strip.set_anchors_and_offsets_preset(Control.PRESET_TOP_WIDE)
	strip.build_pressed.connect(build)
	strip.remove_pressed.connect(remove_building)
	strip.send_pressed.connect(send_claim)
	strip.close_pressed.connect(close)


## Shows a fresh view: the queue, the header button's count of paused jobs and both strips.
func show_view(view: GameView) -> void:
	var service := _screen.service
	service.settle_builds(_screen.entry.game_id, view)
	service.buildings.settle(_screen.entry.game_id, view)
	service.claims.settle(_screen.entry.game_id, view)
	var paused := BuildPanel.paused_count(view)
	var text := GameScreen.BUILD_TEXT
	_screen._build_button.text = text if paused == 0 else "%s (%d paused)" % [text, paused]
	var now := _screen._poller.game_now_ms(view)
	_screen._build_panel.show_view(view, now)
	if _screen._repair_strip.visible:
		_screen._repair_strip.refresh(view)
	update_time(now)


## Counts the strip's times down, and drops the route once it is no longer offered.
func update_time(now_ms: int) -> void:
	if strip.visible and _screen._poller.view != null:
		strip.refresh(_screen._poller.view, now_ms)
	_show_routes()


## A tap on `space`: an own site or building shows its state; a space that could take one, or an
## outer town reserved for the seat, asks the server for its cost and routes first. Any other tap
## closes.
func open_for(space: String, now_ms: int) -> void:
	var view := _screen._poller.view
	if view != null and view.buildings.own_on(space) != null:
		close()
		strip.set_busy(sending)
		strip.show_own(view, space, now_ms)
		return
	if view != null and view.is_claimable(space):
		_open_claim(space)
		return
	var kind := BuildingState.offer_for(view, space)
	if kind.is_empty():
		close()
		return
	close()
	strip.set_busy(sending)
	strip.show_offer(space, kind)
	var request := _preview_request
	var commands := _screen.service.buildings
	var answer := await commands.preview(_screen.entry.game_id, space, kind)
	if not _still_wanted(request, answer):
		return
	var result: ApiResult = answer["result"]
	if result.ok:
		var found: BuildPreview = answer["preview"]
		strip.show_preview(_screen._poller.view, found)
		_show_routes()
	else:
		strip.show_refusal(result.error_message)


func close() -> void:
	_preview_request += 1
	strip.close()
	_show_routes()


## Sends the supply Wagon that claims the town on `space`. The strip stays, saying it is on its way.
func send_claim(space: String) -> void:
	var view := _screen._poller.view
	var command := _screen.service.claims.send.bind(_screen.entry.game_id, space, view)
	if await _send(command, WAGON_SENT_TEXT) and strip.space == space:
		# The view as it is now: a poll answered during the send may have replaced `view`.
		strip.mark_sent(_screen._poller.view)


func _open_claim(space: String) -> void:
	close()
	strip.set_busy(sending)
	strip.show_claim_offer(space)
	var request := _preview_request
	var answer := await _screen.service.claims.preview(_screen.entry.game_id, space)
	if not _still_wanted(request, answer):
		return
	var result: ApiResult = answer["result"]
	if result.ok:
		var found: ClaimPreview = answer["preview"]
		strip.show_claim(_screen._poller.view, found)
		_show_routes()
	else:
		strip.show_refusal(result.error_message)


## Whether the strip still waits for this answer; also lets the banner see it.
func _still_wanted(request: int, answer: Dictionary) -> bool:
	if not is_instance_valid(_screen) or not _screen.is_inside_tree():
		return false
	if request != _preview_request or not strip.visible:
		return false
	var result: ApiResult = answer["result"]
	if not ConnectionBanner.is_connection_failure(result):
		_screen._banner.observe(result)
	return true


func _show_routes() -> void:
	map_buildings.preview = strip.preview
	var route: Array[String] = []
	if strip.claim != null:
		route = strip.claim.route
	map_buildings.claim_route = route


## Adds the repair of a damaged space to the build queue. The strip that asked closes once the job
## is in the queue; after a failed send it stays for another try.
func add_repair(space: String) -> void:
	if _screen._poller.view == null:
		return
	for job in _screen._poller.view.builds:
		if job.kind == "repair" and job.space == space:
			_screen._poll_error_shown = false
			_screen._status_label.text = ALREADY_QUEUED_TEXT
			_screen._repair_strip.close_for(space)
			return
	var command := _screen.service.add_repair.bind(_screen.entry.game_id, space)
	if await _send(command, REPAIR_ADDED_TEXT):
		_screen._repair_strip.close_for(space)


## Adds the offered building to the build queue.
func build(space: String, kind: String) -> void:
	var command := _screen.service.buildings.add.bind(_screen.entry.game_id, space, kind)
	var name := BuildingState.kind_name(kind)
	var added := BUILDING_ADDED_TEXT % (name.left(1).to_upper() + name.substr(1))
	if await _send(command, added) and strip.space == space:
		close()


## Removes the own site or building on `space`; the next view closes its strip.
func remove_building(space: String) -> void:
	var command := _screen.service.buildings.remove.bind(_screen.entry.game_id, space)
	if await _send(command, REMOVED_TEXT) and strip.space == space:
		close()


func move_job(job_id: String, before: String) -> void:
	await _send(_screen.service.move_job.bind(_screen.entry.game_id, job_id, before))


## Removing a started building job removes its site too, which the status line says.
func remove_job(job_id: String) -> void:
	var sent := SENT_TEXT
	if _screen._poller.view != null:
		for job in _screen._poller.view.builds:
			if job.id == job_id and job.kind == "build" and job.started:
				sent = SITE_REMOVED_TEXT
	await _send(_screen.service.remove_job.bind(_screen.entry.game_id, job_id), sent)


func resume_job(job_id: String) -> void:
	await _send(_screen.service.resume_job.bind(_screen.entry.game_id, job_id))


## Runs one command; `sent_text` is the status line once the server has accepted it. A refused one
## is followed by a fresh view too, since the queue may have changed under it. True when what was
## asked for is now so.
func _send(command: Callable, sent_text: String = SENT_TEXT) -> bool:
	if sending or _screen._removed:
		return false
	_set_sending(true)
	_screen._status_label.text = "Sending..."
	var result: ApiResult = await command.call()
	if not is_instance_valid(_screen) or not _screen.is_inside_tree():
		return false
	_set_sending(false)
	if _screen._removed:
		return false
	# A dragged job is shown in its new place at once; a failed move puts it back.
	if not result.ok:
		_screen._build_panel.reset_order()
	# The status line now holds the command's outcome, so an accepted poll must not clear it.
	_screen._poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_screen._banner.observe(result)
	if result.ok:
		_screen._status_label.text = sent_text
	elif lost:
		_screen._status_label.text = LOST_TEXT % result.error_message
	elif result.error_code == "already_queued":
		_screen._status_label.text = ALREADY_QUEUED_TEXT
	else:
		_screen._status_label.text = result.error_message
	if not lost:
		_screen.refresh_now()
	return result.ok or result.error_code == "already_queued"


func _set_sending(on: bool) -> void:
	sending = on
	_screen._build_panel.set_busy(on)
	strip.set_busy(on)
