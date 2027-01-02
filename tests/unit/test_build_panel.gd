extends GutTest
## Covers Builders and the build queue on the client (#530): how the view's Builders and jobs are
## parsed, what the "Build" panel says, removing and resuming jobs (dragging is in
## `test_build_drag.gd`), the strip a tap on a damaged space opens, and the requests the game
## screen sends.

const STORE_PATH := "user://test_build_panel.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const J1 := "a0000000-0000-4000-8000-000000000001"
const J2 := "a0000000-0000-4000-8000-000000000002"
const J3 := "a0000000-0000-4000-8000-000000000003"
const HOUR_MS := 3600000

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## Four jobs: one started, then three waiting.
func _queue() -> GameView:
	var view := GameView.new()
	view.holds = { 0: "0,0" }
	var rows := [["a", "1,0", true], ["b", "2,0", false], ["c", "3,0", false], ["d", "4,0", false]]
	for row: Array in rows:
		var job := GameView.BuildJob.new()
		job.id = row[0]
		job.kind = "repair"
		job.space = row[1]
		job.started = row[2]
		view.builds.append(job)
	return view


func _panel(view: GameView) -> BuildPanel:
	var panel := BuildPanel.new()
	panel.size = Vector2(360, 600)
	add_child_autofree(panel)
	panel.show_view(view, 0)
	await wait_process_frames(2)
	return panel


## The height of the middle of a job's row.
func _middle(panel: BuildPanel, job_id: String) -> float:
	return panel.row_button(job_id, "open").get_global_rect().get_center().y


func _open(api: FakeApiClient) -> GameScreen:
	for poll in 3:
		api.queue(ApiResult.success(200, _golden()))
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	await wait_process_frames(3)
	return screen


func _child(screen: GameScreen, type: Variant) -> Node:
	for node in screen.find_children("*", "", true, false):
		if is_instance_of(node, type):
			return node
	return null


func _button(screen: GameScreen, text: String) -> Button:
	for node in screen.find_children("*", "Button", true, false):
		var button := node as Button
		if button.text.begins_with(text):
			return button
	return null


func _posts(api: FakeApiClient) -> Array:
	var posts: Array = []
	for call in api.calls:
		if call["method"] == "POST":
			var body: Dictionary = call["body"]
			var sent := body.duplicate()
			sent.erase("idempotencyKey")
			posts.append([call["path"], sent])
	return posts


## Builders and the queue (#530): the seat's own in full, another seat's Builder in vision with
## no job, and no other seat's queue.
func test_view_builders_and_queue() -> void:
	var view := GameView.parse(_golden())
	var working := view.own_builders[0]
	var got := [working.slot, working.state, working.space, working.repair_space]
	assert_eq(got, [0, "working", "0,1", "0,1"])
	assert_eq([view.own_builders[1].job_id, view.own_builders[1].travel.destination], ["", "-3,0"])
	assert_eq([view.own_builders[2].state, view.own_builders[2].returns_at], ["lost", 86405000])
	assert_eq(view.other_builders.size(), 1)
	assert_eq([view.other_builders[0].seat, view.other_builders[0].space], [1, "-2,0"])
	var rows: Array = []
	for job in view.builds:
		rows.append([job.kind, job.space, job.started, job.paused])
	var expected := [["repair", "0,1", true, false], ["repair", "-2,0", true, true]]
	expected.append(["repair", "0,2", false, false])
	expected.append(["build", "1,-1", false, false])
	assert_eq(rows, expected)
	assert_eq(working.job_id, view.builds[0].id)


## A view without Builders or a queue, or with an entry that lacks a part, is refused as a whole.
func test_a_bad_builder_or_job_is_refused() -> void:
	var cases: Array = []
	for key: String in ["slot", "state", "jobId", "space", "travel", "repair"]:
		var body := _golden()
		var units: Dictionary = body["units"]
		var builders: Array = units["builders"]
		var builder: Dictionary = builders[0]
		builder.erase(key)
		cases.append([key, body])
	for key: String in ["id", "kind", "space", "started", "paused"]:
		var body := _golden()
		var builds: Array = body["builds"]
		var job: Dictionary = builds[0]
		job.erase(key)
		cases.append(["job " + key, body])
	for key: String in ["builders", "otherBuilders"]:
		var body := _golden()
		var units: Dictionary = body["units"]
		units.erase(key)
		cases.append([key, body])
	var no_queue := _golden()
	no_queue.erase("builds")
	cases.append(["builds", no_queue])
	for case: Array in cases:
		var body: Dictionary = case[1]
		assert_null(GameView.parse(body), str(case[0]))


## The panel says what each Builder does and each job's place and state, counting a repair down.
func test_panel_lists_builders_and_jobs() -> void:
	var panel := await _panel(GameView.parse(_golden()))
	panel.update_times(5000)
	assert_eq(
		panel.builder_lines(),
		[
			"Builder 1: repairing 0,1, 1 h left",
			"Builder 2: on the way home",
			"Builder 3: lost, back in 24 h",
			"Builder 4: away",
		] as Array[String],
	)
	assert_eq(
		panel.job_lines(),
		[
			"1. Repair road: 0,1\nBuilder 1 repairing, 1 h left",
			"2. Repair town and road: Marrowford\nPaused: Builder lost",
			"3. Repair: Seat 2's hold\nWaiting",
			"4. Build lumber camp: 1,-1\nWaiting",
		] as Array[String],
	)
	panel.update_times(65000)
	assert_eq(panel.builder_lines()[0], "Builder 1: repairing 0,1, 59 min left")
	assert_string_contains(panel.job_lines()[0], "59 min left")
	assert_eq(panel.builder_lines()[2], "Builder 3: lost, back in 23 h 59 min")
	panel.update_times(90000000)
	assert_eq(panel.builder_lines()[0], "Builder 1: repairing 0,1, 1 min left", "never 0 min")
	assert_eq(panel.builder_lines()[2], "Builder 3: lost, back in 1 min", "never 0 min")


## A Builder out of the seat's vision (#554) reads only "away", on its own line and its job's, with
## no repair badge or disc on the map and nothing kept from the view that still saw it.
func test_an_away_builder_reads_only_away() -> void:
	var panel := await _panel(GameView.parse(_golden()))
	var body := _golden()
	var units: Dictionary = body["units"]
	var builders: Array = units["builders"]
	builders[0] = {
		"slot": 0, "state": "away", "jobId": J1, "space": null, "travel": null, "repair": null,
	}
	builders.resize(1)
	units["otherBuilders"] = []
	var view := GameView.parse(body)
	panel.show_view(view, 0)
	panel.update_times(5000)
	assert_eq(panel.builder_lines(), ["Builder 1: away"] as Array[String])
	assert_eq(panel.job_lines()[0], "1. Repair road: 0,1\nBuilder 1 away")
	assert_eq(MapMarkers.repair_spaces(view), [] as Array[String])
	var discs := MapMarkers.for_view(view).filter(
		func(marker: MapMarkers.Marker) -> bool: return marker.builder_seat >= 0,
	)
	assert_eq(discs, [])


## A Builder at its hold, stopped by a fight or on the way to its job says so, as does its job.
func test_panel_says_waiting_walkers() -> void:
	var view := _queue()
	var home := GameView.Builder.new()
	home.state = "at_hold"
	var walker := GameView.Builder.new()
	walker.slot = 1
	walker.state = "travelling"
	walker.job_id = "a"
	walker.travel = GameView.Travel.new()
	walker.travel.destination = "1,0"
	view.own_builders = [home, walker]
	var panel := await _panel(view)
	assert_eq(panel.builder_lines()[0], "Builder 1: at the hold")
	assert_eq(panel.builder_lines()[1], "Builder 2: on the way to 1,0")
	assert_string_contains(panel.job_lines()[0], "Builder 2 on the way")
	walker.travel.waiting = true
	panel.show_view(view, 0)
	assert_eq(panel.builder_lines()[1], "Builder 2: stopped by a fight")
	assert_string_contains(panel.job_lines()[0], "Builder 2 stopped by a fight")


## Only a waiting job has a handle and only a paused one Resume; every job can be removed, each
## button is touch-sized and names its job.
func test_panel_buttons_follow_the_job() -> void:
	var panel := await _panel(GameView.parse(_golden()))
	assert_null(panel.row_button(J1, "drag"), "started")
	assert_null(panel.row_button(J2, "drag"))
	assert_not_null(panel.row_button(J3, "drag"))
	assert_null(panel.row_button(J1, "resume"))
	assert_null(panel.row_button(J3, "resume"))
	watch_signals(panel)
	var resume := panel.row_button(J2, "resume")
	assert_gte(resume.custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE)
	resume.pressed.emit()
	assert_signal_emitted_with_parameters(panel, "resume_pressed", [J2])
	panel.row_button(J1, "remove").pressed.emit()
	assert_signal_emitted_with_parameters(panel, "remove_pressed", [J1])
	panel.row_button(J3, "open").pressed.emit()
	assert_signal_emitted_with_parameters(panel, "space_pressed", ["0,2"])
	panel.set_busy(true)
	assert_true(panel.row_button(J1, "remove").disabled)
	assert_false(panel.row_button(J1, "open").disabled)


## An empty queue says how to add to it.
func test_empty_queue_says_what_to_do() -> void:
	var panel := await _panel(GameView.new())
	var texts: Array = []
	for child in panel.get_children():
		texts.append((child as Label).text)
	assert_has(texts, BuildPanel.EMPTY_TEXT)


## The header's "Build" button counts the paused jobs and opens the panel in the shared place: the
## inbox and the other panels close, and opening one of them closes it.
func test_build_button_opens_the_panel() -> void:
	var screen := await _open(FakeApiClient.new())
	var button := _button(screen, "Build (1 paused)")
	var panel: BuildPanel = _child(screen, BuildPanel)
	assert_false(panel.visible)
	screen.set_inbox_collapsed(false)
	button.button_pressed = true
	assert_true(panel.visible)
	assert_true(screen.is_inbox_collapsed())
	_button(screen, "Supply").button_pressed = true
	assert_false(panel.visible)
	button.button_pressed = true
	screen.set_inbox_collapsed(false)
	assert_false(panel.visible)
	for other: String in ["Seats", "Fights"]:
		_button(screen, other).button_pressed = true
		button.button_pressed = true
		assert_false(_button(screen, other).button_pressed, other)
		assert_true(panel.visible, other)


## A tap on a damaged space asks, and Repair sends it.
func test_tapping_a_damaged_space_asks() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api)
	var strip: RepairStrip = _child(screen, RepairStrip)
	assert_false(strip.visible)
	screen._poller.view.builds.clear()
	screen._on_space_tapped("0,0")
	assert_false(strip.visible, "not damaged")
	# That tap selected the Soldier there; the next one would only choose its destination.
	screen._on_order_cancelled()
	screen._on_space_tapped("-2,0")
	assert_true(strip.visible)
	assert_string_starts_with(strip.text(), "Damaged town and road: ")
	api.queue(ApiResult.success(200, { "jobId": J1 }))
	strip.repair_button().pressed.emit()
	await wait_process_frames(2)
	assert_eq(_posts(api), [["/games/g1/builds", { "space": "-2,0" }]])
	assert_false(strip.visible, "the job is added: nothing more to do")


## No repair is offered for a space whose repair is already in the queue, waiting or paused, and an
## open strip closes when a fresh view lists the job (#589).
func test_a_queued_repair_is_not_offered_again() -> void:
	var screen := await _open(FakeApiClient.new())
	var strip: RepairStrip = _child(screen, RepairStrip)
	screen._on_space_tapped("-2,0")
	assert_false(strip.visible, "the golden queue has it, paused")
	var view := screen._poller.view
	var queued: Array[GameView.BuildJob] = view.builds.duplicate()
	view.builds.clear()
	screen._on_order_cancelled()
	screen._on_space_tapped("-2,0")
	assert_true(strip.visible, "not queued")
	view.builds.assign(queued)
	for job in view.builds:
		job.paused = false
	screen._build_desk.show_view(view)
	assert_false(strip.visible, "queued meanwhile")


## Repair works with the build panel closed. The strip stays for another try after a failed send,
## closes when the server says the job is already queued, and is not closed for another space.
func test_repair_closes_the_strip_only_when_done() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api)
	var strip: RepairStrip = _child(screen, RepairStrip)
	screen._poller.view.builds.clear()
	screen._on_space_tapped("-2,0")
	assert_false((_child(screen, BuildPanel) as BuildPanel).visible)
	api.clear_queue()
	api.queue(ApiResult.network_failure())
	await screen._build_desk.add_repair("-2,0")
	assert_true(strip.visible, "failed: try again")
	strip.close_for("9,9")
	assert_true(strip.visible, "asks about another space")
	api.queue(ApiResult.failure(409, "already_queued", "Already queued."))
	await screen._build_desk.add_repair("-2,0")
	assert_false(strip.visible, "already queued")


## While a unit's destination is being chosen a tap only sets it.
func test_choosing_a_destination_does_not_ask() -> void:
	var screen := await _open(FakeApiClient.new())
	var strip: RepairStrip = _child(screen, RepairStrip)
	screen._on_space_tapped("3,-3")
	screen._on_space_tapped("-2,0")
	assert_false(strip.visible)


## Move, remove and resume post to the job's own addresses, a move to the end as null.
func test_commands_post_to_the_job() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api)
	api.calls.clear()
	for attempt in 4:
		api.queue(ApiResult.success(200, { }))
		api.queue(ApiResult.success(200, _golden()))
	await screen._build_desk.move_job(J3, J2)
	await screen._build_desk.move_job(J3, "")
	await screen._build_desk.remove_job(J1)
	await screen._build_desk.resume_job(J2)
	var base := "/games/g1/builds/"
	assert_eq(
		_posts(api),
		[
			[base + J3 + "/move", { "before": J2 }],
			[base + J3 + "/move", { "before": null }],
			[base + J1 + "/remove", { }],
			[base + J2 + "/resume", { }],
		],
	)


## An unanswered add is retried with the same key, until a removal forgets it.
func test_add_keys_are_kept_until_settled() -> void:
	var api := FakeApiClient.new()
	var session := Session.new(api, _store)
	session.load_saved()
	var service := GameService.new(session)
	api.queue(ApiResult.network_failure())
	await service.add_repair("g1", "1,0")
	api.queue(ApiResult.network_failure())
	await service.add_repair("g1", "1,0")
	api.queue(ApiResult.success(200, { }))
	await service.remove_job("g1", J1)
	await service.add_repair("g1", "1,0")
	var keys: Array = []
	for call in api.calls:
		var body: Dictionary = call["body"]
		if body.has("idempotencyKey"):
			keys.append(body["idempotencyKey"])
	assert_eq(keys.size(), 3)
	assert_eq(keys[0], keys[1])
	assert_ne(keys[1], keys[2])
