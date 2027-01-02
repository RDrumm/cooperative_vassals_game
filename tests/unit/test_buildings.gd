extends GutTest
## Covers sites and resource buildings on the client (#506): how the view's `buildings` and build
## jobs are parsed, which space is offered what, the strip a tap opens (the route before building,
## a site's and a building's state, removal), the requests sent, and what the map draws.

const STORE_PATH := "user://test_buildings.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
const J1 := "a0000000-0000-4000-8000-000000000001"

var _store: SessionStore


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## The golden view with no jobs and no buildings, so that any space may be tried.
func _bare() -> Dictionary:
	var body := _golden()
	body["builds"] = []
	body["fights"] = []
	body["buildings"] = { "own": [], "others": [] }
	return body


func _open(api: FakeApiClient, body: Dictionary) -> GameScreen:
	for poll in 3:
		api.queue(ApiResult.success(200, body))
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
	api.clear_queue()
	return screen


func _preview_body() -> Dictionary:
	return {
		"space": "1,-1",
		"building": "gold_mine",
		"access": "1,-1",
		"cost": [{ "good": "wood", "amount": 20 }],
		"makes": { "good": "gold", "amount": 2 },
		"materialsRoute": ["-3,0", "-2,0", "1,-1"],
		"town": "-1,0",
		"productRoute": ["1,-1", "-1,0"],
	}


func _sent(api: FakeApiClient, method: String) -> Array:
	var found: Array = []
	for call in api.calls:
		if call["method"] != method:
			continue
		var body: Variant = call["body"]
		var sent: Dictionary = { }
		if body is Dictionary:
			sent = (body as Dictionary).duplicate()
			sent.erase("idempotencyKey")
		found.append([call["path"], sent])
	return found


## The server's golden view: a site in sight with its progress, one out of sight whose Builder has
## not arrived, a finished farm, another seat's mine, and a build job naming its building.
func test_the_golden_view_holds_the_buildings() -> void:
	var view := GameView.parse(_golden())
	var quarry := view.buildings.own_on("-2,0")
	var got := [quarry.kind, quarry.built, quarry.on_map, quarry.progress.cap_ms]
	assert_eq(got, ["quarry", false, true, 12960000])
	assert_eq([quarry.cost[0].amount, quarry.arrived[0].amount], [15, 9])
	var fishery := view.buildings.own_on("3,0")
	assert_eq([fishery.on_map, fishery.access, fishery.progress], [false, "2,0", null])
	var farm := view.buildings.own_on("-1,0")
	assert_eq([farm.built, farm.makes[0].good, farm.next_wagon_at], [true, "grain", 9000])
	var other := view.buildings.others[0]
	assert_eq([other.seat, other.space, other.kind, other.built], [1, "2,-2", "mine", false])
	var job := view.builds[-1]
	assert_eq([job.kind, job.building, job.space], ["build", "lumber_camp", "1,-1"])


## A view without `buildings`, with a site lacking a part, or with a build job that names no
## building is refused as a whole.
func test_bad_buildings_are_refused() -> void:
	var missing := _golden()
	missing.erase("buildings")
	assert_null(GameView.parse(missing))
	for key: String in ["space", "kind", "access", "built", "onMap", "cost", "arrived", "progress"]:
		var body := _golden()
		var buildings: Dictionary = body["buildings"]
		var own: Array = buildings["own"]
		var site: Dictionary = own[0]
		site.erase(key)
		assert_null(GameView.parse(body), key)
	var nameless := _golden()
	var builds: Array = nameless["builds"]
	var last: Dictionary = builds[-1]
	last.erase("building")
	assert_null(GameView.parse(nameless))


## Progress counts on from `countingSince` as far as the materials allow, never below what was done,
## and stands still while nobody is building.
func test_progress_is_capped_by_the_materials() -> void:
	var progress := BuildingState.Progress.new()
	progress.work_done_ms = 100
	progress.cap_ms = 500
	progress.total_ms = 1000
	assert_eq(progress.done_at(10000), 100, "nobody building")
	progress.counting_since = 1000
	assert_eq(progress.done_at(1200), 300)
	assert_eq(progress.done_at(9000), 500, "the share of materials")
	progress.cap_ms = 50
	assert_eq(progress.done_at(9000), 100, "what is built stays")


## A deposit offers its own building and open ground next to an own town a farm; a place, water or
## forest without a mark, ground away from towns, and a taken or queued space offer nothing.
func test_which_building_a_space_is_offered() -> void:
	var view := GameView.parse(_bare())
	view.deposits["1,-1"] = "timber"
	assert_eq(BuildingState.offer_for(view, "1,-1"), "lumber_camp")
	for mark: String in BuildingState.MARK_KINDS:
		view.deposits["1,-1"] = mark
		assert_eq(BuildingState.offer_for(view, "1,-1"), BuildingState.MARK_KINDS[mark])
	view.deposits.erase("1,-1")
	view.towns = { "0,1": 0 }
	view.terrain["1,0"] = "open"
	view.spaces.append("1,0")
	assert_eq(BuildingState.offer_for(view, "1,0"), "farm", "next to the own town")
	view.towns = { "0,1": 1 }
	assert_eq(BuildingState.offer_for(view, "1,0"), "", "another seat's town")
	view.towns = { "0,1": 0 }
	view.terrain["1,0"] = "forest"
	assert_eq(BuildingState.offer_for(view, "1,0"), "")
	assert_eq(BuildingState.offer_for(view, "0,1"), "", "a town")
	assert_eq(BuildingState.offer_for(view, "0,0"), "", "the capital")
	assert_eq(BuildingState.offer_for(view, "-3,0"), "", "a hold")
	view.deposits["1,0"] = "ore"
	var job := GameView.BuildJob.new()
	job.kind = "build"
	job.space = "1,0"
	view.builds.append(job)
	assert_eq(BuildingState.offer_for(view, "1,0"), "", "already queued")
	view.builds.clear()
	var other := BuildingState.Other.new()
	other.space = "1,0"
	view.buildings.others.append(other)
	assert_eq(BuildingState.offer_for(view, "1,0"), "", "another's building")


## A tap on a buildable space asks for the route first; only then is there a button, which sends
## the add-job call with the building, and the route leaves the map once it is added.
func test_the_route_is_shown_before_building() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _bare())
	var strip := screen._build_desk.strip
	api.queue(ApiResult.success(200, _preview_body()))
	screen._on_space_tapped("1,-1")
	await wait_process_frames(2)
	var path := "/games/g1/builds/preview?space=1%2C-1&building=gold_mine"
	assert_eq(_sent(api, "GET").filter(func(call: Array) -> bool: return call[0] == path).size(), 1)
	assert_true(strip.visible)
	assert_string_contains(strip.text(), "Costs Wood 20")
	assert_string_contains(strip.text(), "Makes Gold 2")
	assert_string_contains(strip.text(), "Goods go to Cinderwick.")
	var preview := screen._build_desk.map_buildings.preview
	assert_eq(preview.materials_route, ["-3,0", "-2,0", "1,-1"] as Array[String])
	assert_eq(screen._build_desk.map_buildings.route_points(preview.product_route).size(), 2)
	assert_eq(_sent(api, "POST"), [], "nothing is built by looking")
	api.queue(ApiResult.success(200, { "jobId": J1 }))
	strip.action_button().pressed.emit()
	await wait_process_frames(2)
	var added := { "space": "1,-1", "building": "gold_mine" }
	assert_eq(_sent(api, "POST"), [["/games/g1/builds", added]])
	assert_false(strip.visible)
	assert_null(screen._build_desk.map_buildings.preview)


## A refused place says the server's reason and offers no button and no route.
func test_a_refused_place_says_why() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _bare())
	var strip := screen._build_desk.strip
	api.queue(ApiResult.failure(409, "out_of_range", "That is too far.", ApiResult.KIND_CLIENT_ERROR))
	screen._on_space_tapped("1,-1")
	await wait_process_frames(2)
	assert_string_contains(strip.text(), "That is too far.")
	assert_false(strip.action_button().visible)
	assert_null(screen._build_desk.map_buildings.preview)


## An answer that arrives after the strip was closed does not reopen it or draw a route.
func test_a_late_preview_is_dropped() -> void:
	var api := DeferredApiClient.new()
	var session := Session.new(api, _store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	screen._poller.stop()
	screen._poller.view = GameView.parse(_bare())
	screen._build_desk.open_for("1,-1", 0)
	screen._build_desk.close()
	api.answer(api.calls.size() - 1, ApiResult.success(200, _preview_body()))
	await wait_process_frames(2)
	assert_false(screen._build_desk.strip.visible)
	assert_null(screen._build_desk.map_buildings.preview)


## An own site says what arrived, and its progress only while the server sends it; a finished
## building says what it makes and when its next Wagon leaves.
func test_the_strip_of_an_own_site_and_building() -> void:
	var view := GameView.parse(_golden())
	var strip := BuildingStrip.new()
	add_child_autofree(strip)
	strip.show_own(view, "-2,0", 2000)
	assert_string_contains(strip.text(), "Your quarry site")
	assert_string_contains(strip.text(), "Arrived: Wood 9 of 15")
	assert_string_contains(strip.text(), "Built 16%, materials allow 60%")
	strip.show_own(view, "3,0", 2000)
	assert_string_contains(strip.text(), BuildingStrip.UNSEEN_TEXT)
	assert_string_contains(strip.text(), BuildingStrip.NOT_THERE_TEXT)
	assert_false(strip.text().contains("Built"), "no progress out of sight")
	strip.show_own(view, "-1,0", 9000 - 3600000)
	assert_string_contains(strip.text(), "Makes Grain 2")
	assert_string_contains(strip.text(), "Next Wagon in 1 h")
	assert_false(strip.text().contains("Arrived"), "a building stores nothing")
	strip.show_own(view, "9,9", 0)
	assert_false(strip.visible, "nothing of the seat's there")


## A site that will be finished counts down to it.
func test_progress_text_names_the_finish() -> void:
	var progress := BuildingState.Progress.new()
	progress.total_ms = 7200000
	progress.cap_ms = 7200000
	progress.counting_since = 0
	progress.finishes_at = 7200000
	var text := BuildingStrip.progress_text(progress, 3600000)
	assert_eq(text, "Built 50%, finished in 1 h")


## A finished building's strip has no button: it cannot be removed (#587). A site's keeps Remove,
## also when the strip goes from one to the other.
func test_only_a_site_offers_remove() -> void:
	var view := GameView.parse(_golden())
	var strip := BuildingStrip.new()
	add_child_autofree(strip)
	strip.show_own(view, "-1,0", 0)
	assert_false(strip.action_button().visible, "a finished building")
	strip.show_own(view, "-2,0", 0)
	assert_true(strip.action_button().visible, "a site")
	assert_eq(strip.action_button().text, BuildingStrip.REMOVE_TEXT)
	strip.show_own(view, "-1,0", 0)
	assert_false(strip.action_button().visible, "a finished building again")


## Remove sends a site's space to the server, from a touch-sized button.
func test_remove_sends_the_space() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _golden())
	var strip := screen._build_desk.strip
	screen._on_space_tapped("-2,0")
	assert_true(strip.visible)
	assert_gte(strip.action_button().custom_minimum_size.y, TouchLayout.MIN_TOUCH_SIZE)
	api.queue(ApiResult.success(200, { }))
	strip.action_button().pressed.emit()
	await wait_process_frames(2)
	assert_eq(_sent(api, "POST"), [["/games/g1/buildings/-2%2C0/remove", { }]])
	assert_false(strip.visible)


## Removing a started building job says that its site went too.
func test_removing_a_started_build_job_says_so() -> void:
	var api := FakeApiClient.new()
	var screen := await _open(api, _golden())
	var job := screen._poller.view.builds[-1]
	job.started = true
	api.queue(ApiResult.success(200, { }))
	# The poll that follows the command.
	api.queue(ApiResult.success(200, _golden()))
	await screen._build_desk.remove_job(job.id)
	assert_eq(screen._status_label.text, BuildDesk.SITE_REMOVED_TEXT)


## A Builder at a building site is said to be there, not stopped by a fight.
func test_the_queue_names_a_building_job() -> void:
	var view := GameView.parse(_golden())
	var job := view.builds[-1]
	var builder := view.own_builders[0]
	builder.job_id = job.id
	builder.repair_space = ""
	assert_eq(BuildPanel.job_state(view, job, 0), "Builder 1 at the site")
	var said := BuildPanel.builder_text(view, builder, 0)
	assert_eq(said, "Builder 1: at the lumber camp site, 1,-1")


## The map draws every site and building it is sent, with its owner, and an own site only once its
## Builder has arrived.
func test_the_map_marks_owners_and_leaves_out_unreached_sites() -> void:
	var view := GameView.parse(_golden())
	var found: Array = []
	for mark in MapBuildings.marks(view):
		found.append([mark.seat, mark.space, mark.kind, mark.built])
	var expected := [[0, "-2,0", "quarry", false], [0, "-1,0", "farm", true]]
	expected.append([1, "2,-2", "mine", false])
	assert_eq(found, expected)


## A site or building says whose it is by its picture's colour alone: the layer writes no seat
## number or other text on the map (#589).
func test_the_building_layer_writes_no_numbers() -> void:
	var source := (MapBuildings as GDScript).source_code
	assert_string_contains(source, "MapSprites.building(mark.kind, mark.seat")
	# The map's own text helpers write too.
	for writer: String in ["draw_string", "_draw_text", "_draw_town_number"]:
		assert_false(source.contains(writer), writer)


## Every kind has a picture as a site and as a building, and they differ.
func test_every_kind_has_its_pictures() -> void:
	var kinds: Array = BuildingState.MARK_KINDS.values()
	kinds.append(BuildingState.FARM)
	for kind: String in kinds:
		var site := MapSprites.building(kind, 0, false).texture.get_image().get_data()
		var built := MapSprites.building(kind, 0, true).texture.get_image().get_data()
		assert_ne(site, built, kind)
