class_name BuildPanel
extends ReorderList
## The game screen's "Build" view (#530): what each of the seat's Builders is doing, then its build
## queue in order. A waiting job can be dragged to another place; a started one is locked. Every job
## can be removed and a paused one resumed; pressing a job's text moves the map to it. It only shows
## what it is given; the game screen sends the commands.

signal resume_pressed(job_id: String)

const EMPTY_TEXT := (
	"No jobs. Tap a damaged road, town or building of yours on the map to add a repair, or a "
	+ "resource or a space by your town to build."
)

var _view: GameView
var _now_ms: int = 0
var _builder_labels: Array[Label] = []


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
	_write_rows()


func builder_lines() -> Array[String]:
	var lines: Array[String] = []
	for label in _builder_labels:
		lines.append(label.text)
	return lines


func job_lines() -> Array[String]:
	return row_texts()


func _job(job_id: String) -> GameView.BuildJob:
	for job in _view.builds:
		if job.id == job_id:
			return job
	return null


func _can_move(job_id: String) -> bool:
	var job := _job(job_id)
	return job != null and not job.started


func _row_text(job_id: String, number: int) -> String:
	var job := _job(job_id)
	return "" if job == null else job_text(_view, job, number, _now_ms)


func _fill() -> void:
	_builder_labels = []
	if _view == null:
		return
	_add_label("Builders")
	for builder in _view.own_builders:
		_builder_labels.append(_add_label(builder_text(_view, builder, _now_ms)))
	_add_label("Build queue")
	if _view.builds.is_empty():
		_add_label(EMPTY_TEXT)
	for job in _view.builds:
		_add_job(job)


func _add_job(job: GameView.BuildJob) -> void:
	var row := _add_row(job.id, job.space)
	if job.paused:
		var resume := _add_button(row, "Resume", "resume")
		resume.theme_type_variation = GameTheme.MAIN_BUTTON
		_make_command(resume, func() -> void: resume_pressed.emit(job.id))
	_add_remove(row, job.id)
