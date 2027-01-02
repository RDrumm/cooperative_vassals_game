class_name SendQueueDesk
extends RefCounted
## What the game screen does for its `SendQueuePanel` (#496): keeps it up to date and sends the
## moves and removals.

const CHANGED_TEXT := "Waiting list changed."
const GONE_TEXT := "Too late: it has already left or was removed."
const LOST_TEXT := "Change not sent: %s Try again."

var panel := SendQueuePanel.new()
## True while a command is on its way.
var sending: bool = false

var _screen: GameScreen
## The item the status line says is waiting, "" for none, that text, and the requests made before
## it was queued.
var _noticed: String = ""
var _notice: String = ""
var _asked_before: int = 0


func _init(screen: GameScreen) -> void:
	_screen = screen
	panel.visible = false
	panel.move_requested.connect(move)
	panel.remove_pressed.connect(remove)
	panel.space_pressed.connect(screen._map.show_space)


func show_view(view: GameView) -> void:
	panel.show_view(view)


## Says in the status line that the send `result` queued waits, until the item is no longer listed.
func report_queued(result: ApiResult, text: String) -> void:
	_screen._status_label.text = text
	_noticed = str(result.body.get("messageId", result.body.get("orderId", "")))
	_notice = text
	_asked_before = _screen._poller.requests_made


## Takes that text off once a view asked for after the send no longer lists the item. Call it for
## every accepted answer.
func settle_notice() -> void:
	var poller := _screen._poller
	if _noticed.is_empty() or poller.accepted_request <= _asked_before:
		return
	for item in poller.view.send_queue.items:
		if item.id == _noticed:
			return
	# A later command may have written over it.
	if _screen._status_label.text == _notice:
		_screen._status_label.text = ""
	_noticed = ""


func move(item_id: String, before: String) -> void:
	await _run(_screen.service.queued.move.bind(_screen.entry.game_id, item_id, before))


func remove(item_id: String) -> void:
	var item := panel.item(item_id)
	if item != null:
		await _run(_screen.service.queued.remove.bind(_screen.entry.game_id, item))


## Runs one command. A refused one is followed by a fresh view too, since the list may have changed
## under it.
func _run(command: Callable) -> void:
	if sending or _screen._removed:
		return
	sending = true
	panel.set_busy(true)
	_screen._status_label.text = "Sending..."
	var result: ApiResult = await command.call()
	if not is_instance_valid(_screen) or not _screen.is_inside_tree():
		return
	sending = false
	panel.set_busy(false)
	if _screen._removed:
		return
	# A dragged row is shown in its new place at once; a failed move puts it back.
	if not result.ok:
		panel.reset_order()
	# The status line now holds the command's outcome, so an accepted poll must not clear it.
	_screen._poll_error_shown = false
	var lost := ConnectionBanner.is_connection_failure(result)
	if not lost:
		_screen._banner.observe(result)
	if result.ok:
		_screen._status_label.text = CHANGED_TEXT
	elif lost:
		_screen._status_label.text = LOST_TEXT % result.error_message
	elif result.error_code == "queued_not_found":
		_screen._status_label.text = GONE_TEXT
	else:
		_screen._status_label.text = result.error_message
	if not lost:
		_screen.refresh_now()
