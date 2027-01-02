class_name BuildPanel
extends VBoxContainer
## The game screen's "Build" view (#530): what each of the seat's Builders is doing, then its build
## queue in order. A waiting job has a handle to drag it to another place; while it is held its row
## is highlighted and moves to where it would land. A started one is locked.
## Every job can be removed and a paused one resumed; pressing a job's text moves the map to it. It
## only shows what it is given; the game screen sends the commands.

signal remove_pressed(job_id: String)
signal resume_pressed(job_id: String)
## `before` is the waiting job to put it in front of, or "" for the end of the queue.
signal move_requested(job_id: String, before: String)
signal space_pressed(space: String)

const EMPTY_TEXT := (
	"No jobs. Tap a damaged road, town or building of yours on the map to add a repair, or a "
	+ "resource or a space by your town to build."
)
const HANDLE_TEXT := "≡"

var _view: GameView
var _now_ms: int = 0
var _busy: bool = false
## The job being dragged, or "". The list is not rebuilt under the finger.
var _dragged: String = ""
## The job ids in the order their rows are shown, which during and just after a drag is not the
## view's.
var _order: Array[String] = []
## The order the rows had when the drag began.
var _start: Array[String] = []
## The waiting job the dragged one is shown in front of, or "" for the end.
var _before: String = ""
## The job whose move is being sent, or "", and the job it was put in front of.
var _sent: String = ""
var _sent_before: String = ""
var _builder_labels: Array[Label] = []
var _job_buttons: Dictionary[String, Button] = { }
var _rows: Dictionary[String, Control] = { }


func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL


static func paused_count(view: GameView) -> int:
	var count := 0
	for job in view.builds:
		if job.paused:
			count += 1
	return count


## "Builder 1: repairing Marrowford, 1 h left"; `now_ms` is game time.
static func builder_text(view: GameView, builder: GameView.Builder, now_ms: int) -> String:
	var state := "at the hold"
	if builder.state == "lost":
		state = "lost"
		if builder.returns_at >= 0:
			state += ", back in %s" % ServerClock.format_left(builder.returns_at - now_ms)
	elif builder.state == "away":
		state = "away"
	elif builder.travel != null and builder.travel.waiting:
		state = "stopped by a fight"
	elif builder.state == "travelling":
		if builder.job_id.is_empty():
			state = "on the way home"
		else:
			state = "on the way to %s" % MapMarkers.space_label(view, builder.travel.destination)
	elif builder.state == "working":
		state = _work_text(view, builder, now_ms)
	return "Builder %d: %s" % [builder.slot + 1, state]


static func _work_text(view: GameView, builder: GameView.Builder, now_ms: int) -> String:
	if builder.repair_space.is_empty():
		var job := _building_job(view, builder.job_id)
		if job == null:
			return "stopped by a fight"
		var site := MapMarkers.space_label(view, job.space)
		return "at the %s site, %s" % [BuildingState.kind_name(job.building), site]
	var left := ServerClock.format_left(builder.repair_done_at - now_ms)
	return "repairing %s, %s left" % [MapMarkers.space_label(view, builder.repair_space), left]


## The building job `job_id`, or null.
static func _building_job(view: GameView, job_id: String) -> GameView.BuildJob:
	for job in view.builds:
		if job.id == job_id and job.kind == "build":
			return job
	return null


## The state line of a job: who is on it and how far, "Waiting" or why it is paused.
static func job_state(view: GameView, job: GameView.BuildJob, now_ms: int) -> String:
	if job.paused:
		return "Paused: Builder lost"
	for builder in view.own_builders:
		if builder.job_id != job.id:
			continue
		var who := "Builder %d" % (builder.slot + 1)
		if builder.state == "away":
			return "%s away" % who
		if builder.travel != null and builder.travel.waiting:
			return "%s stopped by a fight" % who
		if builder.state == "travelling":
			return "%s on the way" % who
		if builder.repair_space.is_empty():
			if job.kind == "build":
				return "%s at the site" % who
			return "%s stopped by a fight" % who
		var left := ServerClock.format_left(builder.repair_done_at - now_ms)
		return "%s repairing, %s left" % [who, left]
	return "Waiting"


## "1. Repair road: Marrowford" or "2. Build quarry: 3,1", with the state line under it. A repair
## names what is left to repair on its space, and only "Repair" once that is nothing (its Builder
## goes on for the neighbours).
static func job_text(view: GameView, job: GameView.BuildJob, number: int, now_ms: int) -> String:
	var things := DamageState.repairable(view, job.space)
	var what := "Repair" if things.is_empty() else "Repair %s" % " and ".join(things)
	if job.kind == "build":
		what = "Build %s" % BuildingState.kind_name(job.building)
	return "%d. %s: %s\n%s" % [
		number,
		what,
		MapMarkers.space_label(view, job.space),
		job_state(view, job, now_ms),
	]


## Shows `view`'s Builders and queue as they are at `now_ms`.
func show_view(view: GameView, now_ms: int) -> void:
	_view = view
	_now_ms = now_ms
	if _dragged.is_empty():
		_rebuild()


## Rewrites the texts alone, so the times left count down between views.
func update_times(now_ms: int) -> void:
	_now_ms = now_ms
	if _view == null:
		return
	for index in mini(_builder_labels.size(), _view.own_builders.size()):
		_builder_labels[index].text = builder_text(_view, _view.own_builders[index], now_ms)
	_write_jobs()


## While a command is under way no other can be given.
func set_busy(busy: bool) -> void:
	_busy = busy
	if not busy:
		_sent = ""
	for button: Node in find_children("*", "Button", true, false):
		if button.has_meta("command"):
			(button as Button).disabled = busy


## The waiting job that `job_id`, at the height `y`, goes in front of: the first other waiting one
## shown whose middle is lower, or "" for the end.
func drop_target(job_id: String, y: float) -> String:
	for id in _order:
		if id == job_id or not _is_waiting(id):
			continue
		var row: Control = _rows[id]
		if y < row.get_global_rect().get_center().y:
			return id
	return ""


## Holds the waiting job `job_id`: its row is highlighted until it is let go.
func start_drag(job_id: String) -> void:
	_dragged = job_id
	_start = _order.duplicate()
	_before = _next_waiting(_start, job_id)
	_job_buttons[job_id].theme_type_variation = GameTheme.MAIN_BUTTON


## Moves the held job's row to where it would land at the height `y`.
func drag_to(y: float) -> void:
	if _dragged.is_empty():
		return
	var before := drop_target(_dragged, y)
	if before != _before:
		_before = before
		_show_order(_moved(_start, _dragged, before))


## Ends a drag of `job_id` at the height `y`, asking for a move only when the order would change.
## The job stays where it was let go while the move is sent.
func drop(job_id: String, y: float) -> void:
	if _dragged != job_id:
		start_drag(job_id)
	drag_to(y)
	var before := _before
	var moved := before != _next_waiting(_start, job_id)
	_dragged = ""
	_rebuild()
	# A view that arrived during the drag may have started or dropped either job.
	if _busy or not moved or not _is_waiting(job_id):
		return
	if not before.is_empty() and not _is_waiting(before):
		return
	_sent = job_id
	_sent_before = before
	_show_order(_moved(_order, job_id, before))
	move_requested.emit(job_id, before)


## Lets go of a held job without moving it.
func cancel_drag() -> void:
	_dragged = ""
	_rebuild()


## Shows the queue in the view's own order again, unless a job is being held.
func reset_order() -> void:
	_sent = ""
	if _dragged.is_empty():
		_rebuild()


## `order` with `job_id` in front of `before` ("" for the end); unchanged when `before` is already
## the waiting job after it.
func _moved(order: Array[String], job_id: String, before: String) -> Array[String]:
	var moved := order.duplicate()
	if before == _next_waiting(order, job_id):
		return moved
	moved.erase(job_id)
	moved.insert(moved.find(before) if moved.has(before) else moved.size(), job_id)
	return moved


## The waiting job listed after `job_id` in `order`, or "".
func _next_waiting(order: Array[String], job_id: String) -> String:
	for index in range(order.find(job_id) + 1, order.size()):
		if _is_waiting(order[index]):
			return order[index]
	return ""


func _job(job_id: String) -> GameView.BuildJob:
	for job in _view.builds:
		if job.id == job_id:
			return job
	return null


func _is_waiting(job_id: String) -> bool:
	var job := _job(job_id)
	return job != null and not job.started


## Puts the rows, which are the last children, in `order` and numbers them so.
func _show_order(order: Array[String]) -> void:
	_order = order
	var first := get_child_count() - _order.size()
	for index in _order.size():
		move_child(_rows[_order[index]], first + index)
	_write_jobs()


func _write_jobs() -> void:
	for index in _order.size():
		var job := _job(_order[index])
		if job != null:
			_job_buttons[job.id].text = job_text(_view, job, index + 1, _now_ms)


func builder_lines() -> Array[String]:
	var lines: Array[String] = []
	for label in _builder_labels:
		lines.append(label.text)
	return lines


func job_lines() -> Array[String]:
	var lines: Array[String] = []
	for id in _order:
		lines.append(_job_buttons[id].text)
	return lines


## The button of `kind` ("open", "drag", "resume" or "remove") on a job's row, or null.
func job_button(job_id: String, kind: String) -> Button:
	var row: Control = _rows.get(job_id)
	if row == null:
		return null
	for button: Node in row.get_children():
		if button.get_meta("kind", "") == kind:
			return button as Button
	return null


func _rebuild() -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()
	_builder_labels = []
	_job_buttons = { }
	_rows = { }
	_order = []
	if _view == null:
		return
	_add_label("Builders")
	for builder in _view.own_builders:
		_builder_labels.append(_add_label(builder_text(_view, builder, _now_ms)))
	_add_label("Build queue")
	if _view.builds.is_empty():
		_add_label(EMPTY_TEXT)
	for index in _view.builds.size():
		_add_job(index)
	_keep_sent_move()


## While a move is being sent, a view from before it does not put the row back. A view in which
## either job has started or gone is shown as it is.
func _keep_sent_move() -> void:
	if _sent.is_empty() or not _is_waiting(_sent):
		return
	if _sent_before.is_empty() or _is_waiting(_sent_before):
		_show_order(_moved(_order, _sent, _sent_before))


func _add_label(text_now: String) -> Label:
	var label := Label.new()
	label.text = text_now
	label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	add_child(label)
	return label


func _add_job(index: int) -> void:
	var job := _view.builds[index]
	var row := HBoxContainer.new()
	add_child(row)
	_rows[job.id] = row
	_order.append(job.id)
	if job.started:
		var gap := Control.new()
		gap.custom_minimum_size = Vector2(TouchLayout.MIN_TOUCH_SIZE, 0)
		row.add_child(gap)
	else:
		var handle := _add_button(row, HANDLE_TEXT, "drag")
		handle.gui_input.connect(_on_handle_input.bind(job.id))
	var open := _add_button(row, job_text(_view, job, index + 1, _now_ms), "open")
	open.theme_type_variation = GameTheme.LIST_BUTTON
	open.alignment = HORIZONTAL_ALIGNMENT_LEFT
	open.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	open.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	# A drag over the text scrolls the list.
	open.mouse_filter = Control.MOUSE_FILTER_PASS
	open.pressed.connect(func() -> void: space_pressed.emit(job.space))
	_job_buttons[job.id] = open
	if job.paused:
		var resume := _add_button(row, "Resume", "resume")
		resume.theme_type_variation = GameTheme.MAIN_BUTTON
		_make_command(resume, func() -> void: resume_pressed.emit(job.id))
	_make_command(_add_button(row, "✕", "remove"), func() -> void: remove_pressed.emit(job.id))


func _add_button(row: Control, text_now: String, kind: String) -> Button:
	var button := Button.new()
	button.text = text_now
	button.set_meta("kind", kind)
	row.add_child(TouchLayout.touch_sized(button))
	return button


func _make_command(button: Button, on_press: Callable) -> void:
	button.set_meta("command", true)
	button.disabled = _busy
	button.pressed.connect(on_press)


## A touch arrives here as the mouse button and motion the engine makes of it.
func _on_handle_input(event: InputEvent, job_id: String) -> void:
	var motion := event as InputEventMouseMotion
	if motion != null:
		if _dragged == job_id:
			drag_to(motion.global_position.y)
		return
	var press := event as InputEventMouseButton
	if press == null or press.button_index != MOUSE_BUTTON_LEFT:
		return
	if press.pressed:
		start_drag(job_id)
	elif _dragged == job_id:
		# Deferred: both rebuild the list, which frees the handle now handling its release.
		if press.canceled:
			cancel_drag.call_deferred()
		else:
			drop.call_deferred(job_id, press.global_position.y)


## A list hidden mid-drag may never hear the release.
func _notification(what: int) -> void:
	if what == NOTIFICATION_VISIBILITY_CHANGED and not _dragged.is_empty():
		if not is_visible_in_tree():
			cancel_drag()
