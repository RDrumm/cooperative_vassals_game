class_name BuildPanel
extends VBoxContainer
## The game screen's "Build" view (#530): what each of the seat's Builders is doing, then its build
## queue in order. A waiting job has a handle to drag it to another place; a started one is locked.
## Every job can be removed and a paused one resumed; pressing a job's text moves the map to it. It
## only shows what it is given; the game screen sends the commands.

signal remove_pressed(job_id: String)
signal resume_pressed(job_id: String)
## `before` is the waiting job to put it in front of, or "" for the end of the queue.
signal move_requested(job_id: String, before: String)
signal space_pressed(space: String)

const EMPTY_TEXT := "No jobs. Tap a damaged road on the map to add a repair."
const HANDLE_TEXT := "≡"
const DRAGGED_ALPHA := 0.5

var _view: GameView
var _now_ms: int = 0
var _busy: bool = false
## The job being dragged, or "". The list is not rebuilt under the finger.
var _dragged: String = ""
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


## "Builder 1: repairing your town, 1:00:00 left"; `now_ms` is game time.
static func builder_text(view: GameView, builder: GameView.Builder, now_ms: int) -> String:
	var state := "at the hold"
	if builder.state == "lost":
		state = "lost"
		if builder.returns_at >= 0:
			state += ", back at game time %s" % ServerClock.format_game_time(builder.returns_at)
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
		return "stopped by a fight"
	var left := ServerClock.format_game_time(maxi(builder.repair_done_at - now_ms, 0))
	return "repairing %s, %s left" % [MapMarkers.space_label(view, builder.repair_space), left]


## The state line of a job: who is on it and how far, "Waiting" or why it is paused.
static func job_state(view: GameView, job: GameView.BuildJob, now_ms: int) -> String:
	if job.paused:
		return "Paused: Builder lost"
	for builder in view.own_builders:
		if builder.job_id != job.id:
			continue
		var who := "Builder %d" % (builder.slot + 1)
		if builder.travel != null and builder.travel.waiting:
			return "%s stopped by a fight" % who
		if builder.state == "travelling":
			return "%s on the way" % who
		if builder.repair_space.is_empty():
			return "%s stopped by a fight" % who
		var left := ServerClock.format_game_time(maxi(builder.repair_done_at - now_ms, 0))
		return "%s repairing, %s left" % [who, left]
	return "Waiting"


## "1. Repair road: your town", with the state line under it.
static func job_text(view: GameView, index: int, now_ms: int) -> String:
	var job := view.builds[index]
	return "%d. Repair road: %s\n%s" % [
		index + 1,
		MapMarkers.space_label(view, job.space),
		job_state(view, job, now_ms),
	]


## Shows `view`'s Builders and queue as they are at `now_ms`.
func show_view(view: GameView, now_ms: int) -> void:
	_view = view
	_now_ms = now_ms
	if _dragged.is_empty():
		_rebuild()


## Rewrites the texts alone, so a repair's time left counts down between views.
func update_times(now_ms: int) -> void:
	_now_ms = now_ms
	if _view == null or not _dragged.is_empty():
		return
	for index in mini(_builder_labels.size(), _view.own_builders.size()):
		_builder_labels[index].text = builder_text(_view, _view.own_builders[index], now_ms)
	for index in _view.builds.size():
		var button: Button = _job_buttons.get(_view.builds[index].id)
		if button != null:
			button.text = job_text(_view, index, now_ms)


## While a command is under way no other can be given.
func set_busy(busy: bool) -> void:
	_busy = busy
	for button: Node in find_children("*", "Button", true, false):
		if button.has_meta("command"):
			(button as Button).disabled = busy


## The waiting job that `job_id`, let go at the height `y`, goes in front of: the first other
## waiting one whose middle is lower, or "" for the end.
func drop_target(job_id: String, y: float) -> String:
	for job in _view.builds:
		# A job that arrived during the drag has no row yet.
		if job.id == job_id or job.started or not _rows.has(job.id):
			continue
		var row: Control = _rows[job.id]
		if y < row.get_global_rect().get_center().y:
			return job.id
	return ""


## Ends a drag of `job_id` at the height `y`, asking for a move only when the order would change.
func drop(job_id: String, y: float) -> void:
	_dragged = ""
	var before := drop_target(job_id, y)
	var stays := _next_waiting(job_id) == before
	_rebuild()
	if not _busy and not stays:
		move_requested.emit(job_id, before)


## The waiting job listed after `job_id`, or "".
func _next_waiting(job_id: String) -> String:
	var found := false
	for job in _view.builds:
		if job.id == job_id:
			found = true
		elif found and not job.started:
			return job.id
	return ""


func builder_lines() -> Array[String]:
	var lines: Array[String] = []
	for label in _builder_labels:
		lines.append(label.text)
	return lines


func job_lines() -> Array[String]:
	var lines: Array[String] = []
	for job in _view.builds:
		lines.append(_job_buttons[job.id].text)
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
	if job.started:
		var gap := Control.new()
		gap.custom_minimum_size = Vector2(TouchLayout.MIN_TOUCH_SIZE, 0)
		row.add_child(gap)
	else:
		var handle := _add_button(row, HANDLE_TEXT, "drag")
		handle.gui_input.connect(_on_handle_input.bind(job.id))
	var open := _add_button(row, job_text(_view, index, _now_ms), "open")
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


func _on_handle_input(event: InputEvent, job_id: String) -> void:
	var press := event as InputEventMouseButton
	if press == null or press.button_index != MOUSE_BUTTON_LEFT:
		return
	if press.pressed:
		_dragged = job_id
		_rows[job_id].modulate.a = DRAGGED_ALPHA
	elif _dragged == job_id:
		# Deferred: the drop rebuilds the list, which frees the handle now handling its release.
		drop.call_deferred(job_id, press.global_position.y)
