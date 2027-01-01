extends GutTest
## Covers how the app shows Wagons (#503): what the parser reads of own and other Wagons and of a
## lost one's cargo, what the map draws, what a tap on a Wagon shows and that it follows the view,
## the path drawn for each Wagon the popup shows, in its owner's colour (#549), and that a lost
## Wagon gets the loss notice and a gravestone that both say what it carried.

const GOLDEN := "res://tests/contract/view_seat0.json"
const STORE_PATH := "user://test_wagons.json"
## Game time at which both golden Wagons are still in the space they left.
const NOW := 5000


## A MapView that notes the Wagons it draws, and still draws them.
class RecordingMap:
	extends MapView

	var drawn: Array[String] = []

	## The colour of each route line painted, outlines left out.
	var line_colors: Array[Color] = []

	func _paint_line(points: PackedVector2Array, color: Color, width: float) -> void:
		if color != GamePalette.LINE:
			line_colors.append(color)
		super(points, color, width)

	func _draw_wagon(
			wagon: GameView.Wagon,
			server_ms: int,
			on: MapCamera,
			radius: float,
	) -> void:
		drawn.append("%d %s" % [wagon.seat, wagon.travel.from_space])
		super(wagon, server_ms, on, radius)


func after_each() -> void:
	DirAccess.remove_absolute(STORE_PATH)
	DirAccess.remove_absolute(STORE_PATH + ".tmp")


func _body() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _view() -> GameView:
	return GameView.parse(_body())


func _lost_wagon(view: GameView) -> GameView.Loss:
	for loss in view.losses:
		# The one lost in sight: `test_wagons_away.gd` covers a loss without a place.
		if loss.kind == "wagon" and not loss.space.is_empty():
			return loss
	return null


## Own Wagons carry the viewer's seat and an arrival time, another seat's its own seat and no
## arrival time; both carry where they go and what they carry.
func test_parses_own_and_other_wagons() -> void:
	var view := _view()
	assert_eq(view.wagons.size(), 2)
	var own := view.wagons[0]
	assert_eq(own.seat, view.seat)
	assert_eq(own.arrives_at, 1351000)
	assert_eq(own.travel.destination, "-3,0")
	assert_eq(SupplyPanel.cargo_text(own.cargo), "Grain 40, Food 7")
	var other := view.wagons[1]
	assert_eq(other.seat, 2)
	assert_eq(other.arrives_at, -1)
	assert_eq(SupplyPanel.cargo_text(other.cargo), "Gold 12")


## A lost Wagon's loss is read with its cargo, and a view that leaves the cargo out is refused.
func test_parses_a_lost_wagons_cargo() -> void:
	var loss := _lost_wagon(_view())
	assert_eq(SupplyPanel.cargo_text(loss.cargo), "Logs 2, Wood 9")
	var body := _body()
	for entry: Dictionary in body["losses"]:
		if entry["kind"] == "wagon":
			entry.erase("cargo")
	assert_null(GameView.parse(body))


## The loss notice and the gravestone's info name a lost Wagon, its space and what it carried.
func test_lost_wagon_notice_and_stone_say_what_it_carried() -> void:
	var view := _view()
	var loss := _lost_wagon(view)
	var notice := LossNotice.notice_text(view, loss, 0)
	assert_string_contains(notice, "Wagon lost")
	assert_string_contains(notice, "Logs 2, Wood 9")
	var stones: Array = MapLossMarks.by_space(view, NOW, SeenIds.new()).get(loss.space, [])
	assert_has(stones, loss, "a gravestone where it was lost")
	var info := LossInfo.info_text(view, loss.space, [loss])
	assert_string_contains(info, "Wagon with Logs 2, Wood 9")


## The text of an own Wagon has destination, cargo and the time left until it arrives; another
## seat's names the seat and gives no time; a stopped one says that it waits and counts nothing
## down.
func test_wagon_text() -> void:
	var view := _view()
	var own := WagonInfo.wagon_text(view, view.wagons[0], NOW)
	assert_string_starts_with(own, "Your Wagon to ")
	assert_string_contains(own, "Grain 40, Food 7")
	assert_string_contains(own, "Arrives in 23 min")
	var other := WagonInfo.wagon_text(view, view.wagons[1], NOW)
	assert_string_starts_with(other, "%s's Wagon to " % GameEntry.seat_label(2))
	assert_string_contains(other, "Gold 12")
	assert_false(other.contains("Arrives"), other)
	view.wagons[0].travel.waiting = true
	var waiting := WagonInfo.wagon_text(view, view.wagons[0], NOW)
	assert_string_contains(waiting, "Waiting for a fight")
	assert_false(waiting.contains("Arrives"), waiting)


## A time still to go is shown in whole minutes rounded up, so it never reads "0 min".
func test_format_left() -> void:
	var rows := {
		-1000: "1 min",
		0: "1 min",
		1: "1 min",
		60_000: "1 min",
		60_001: "2 min",
		3_600_000: "1 h",
		4_800_000: "1 h 20 min",
	}
	for ms: int in rows:
		assert_eq(ServerClock.format_left(ms), rows[ms], "%d ms" % ms)


## The open popup counts the time left down between views, and never reads zero.
func test_the_popup_counts_down() -> void:
	var view := _view()
	var info := WagonInfo.new()
	add_child_autofree(info)
	info.open(view, "-1,0", NOW)
	assert_string_contains(info.text(), "Arrives in 23 min")
	info.refresh(view, NOW + 600000)
	assert_string_contains(info.text(), "Arrives in 13 min")
	info.refresh(view, 2000000)
	assert_string_contains(info.text(), "Arrives in 1 min")


## A tap's space names the Wagons drawn there: the space left until the step's end, then the next.
func test_which_wagons_a_space_holds() -> void:
	var view := _view()
	var own := view.wagons[0]
	assert_eq(WagonInfo.ids_in(view, "-1,0", NOW), [own.id] as Array[String])
	assert_eq(WagonInfo.ids_in(view, "-2,0", NOW), [] as Array[String])
	assert_eq(WagonInfo.ids_in(view, "-2,0", own.travel.arrives_at), [own.id] as Array[String])


## The info follows its Wagon into the next view and closes when the Wagon is no longer in it.
func test_info_follows_the_view_and_closes() -> void:
	var view := _view()
	var info := WagonInfo.new()
	add_child_autofree(info)
	info.open(view, "-1,0", NOW)
	assert_true(info.visible)
	view.wagons[0].travel.from_space = "-2,0"
	view.wagons[0].cargo[0].amount = 1
	info.refresh(view, NOW)
	assert_string_contains(info.text(), "Grain 1,")
	view.wagons.remove_at(0)
	info.refresh(view, NOW)
	assert_false(info.visible)
	info.open(view, "5,5", NOW)
	assert_false(info.visible, "nothing there")


## The map draws every Wagon of the view in its owner's seat.
func test_map_draws_wagons() -> void:
	var map := RecordingMap.new()
	map.size = Vector2(360, 300)
	map.clock = ServerClock.new()
	map.clock.observe(NOW, ServerClock.device_now_ms(), 1.0, true)
	add_child_autofree(map)
	map.view = _view()
	await wait_process_frames(2)
	map.drawn.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	assert_has(map.drawn, "0 -1,0")
	assert_has(map.drawn, "2 0,0")


## Each player colour has its own Wagon picture.
func test_wagon_picture_per_player() -> void:
	assert_ne(MapSprites.wagon(0), MapSprites.wagon(1))
	assert_eq(MapSprites.wagon(1), MapSprites.wagon(1))


## On the game screen a tap on a Wagon's hex opens its info, the cross closes it, and a tap
## elsewhere closes it too.
func test_tap_on_the_game_screen_opens_the_info() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, _body()))
	var session := Session.new(api, store)
	session.load_saved()
	var service := GameService.new(session)
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat = 0
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = service
	screen.entry = entry
	add_child_autofree(screen)
	screen.set_process(false)
	screen.refresh_now()
	screen._on_space_tapped("-1,0")
	assert_true(screen._wagon_info.visible)
	assert_string_contains(screen._wagon_info.text(), "Grain 40")
	screen._wagon_info.close_button().pressed.emit()
	assert_false(screen._wagon_info.visible)
	screen._on_space_tapped("-1,0")
	# The screen counts the open popup down as the game clock runs.
	var before := screen._wagon_info.text()
	var later := screen._poller.clock.now_ms(ServerClock.device_now_ms()) + 600000
	screen._poller.clock.observe(later, ServerClock.device_now_ms(), 1.0, true)
	screen._process(0.0)
	assert_ne(screen._wagon_info.text(), before)
	screen._on_space_tapped("-3,0")
	assert_false(screen._wagon_info.visible)


## A map of a straight line of hexes, with own Wagons "w1" and "w2" walking from "-3,0" to "0,0" and
## seat 2's "w3" beside them, under a popup open on "-3,0".
func _wagon_map(map: MapView = autofree(MapView.new())) -> MapView:
	var view := GameView.new()
	view.spaces.assign(["-3,0", "-2,0", "-1,0", "0,0"])
	for id: String in ["w1", "w2", "w3"]:
		var wagon := GameView.Wagon.new()
		wagon.id = id
		wagon.seat = 2 if id == "w3" else view.seat
		wagon.travel = GameView.Travel.new()
		wagon.travel.from_space = "-3,0"
		wagon.travel.to_space = "-2,0"
		wagon.travel.arrives_at = 1000
		wagon.travel.destination = "0,0"
		view.wagons.append(wagon)
	map.size = Vector2(360, 300)
	map.view = view
	var info := WagonInfo.new()
	map.add_wagon_info(info)
	info.open(view, "-3,0", 0)
	return map


## The line of every Wagon the popup shows that has a way left to go.
func _lines(map: MapView, now_ms: int = 0) -> Array[PackedVector2Array]:
	var lines: Array[PackedVector2Array] = []
	for wagon in map.shown_wagons():
		var line := map.wagon_route_points(wagon, map.camera, map.camera.hex_size, now_ms)
		if line.size() >= 2:
			lines.append(line)
	return lines


## Every Wagon the popup shows, another seat's too, has a line from its cart through each hex to the
## destination, also outside vision; closing the popup takes the lines away.
func test_shown_wagons_have_a_path() -> void:
	var map := _wagon_map()
	var lines := _lines(map)
	assert_eq(lines.size(), 3)
	var radius := map.camera.hex_size
	var cart := MapLayout.center_of("-3,0", map.camera) + MapView.WAGON_OFFSET * radius
	for line in lines:
		assert_eq(line.size(), 4)
		assert_eq(line[0], cart)
		for index: int in [1, 2, 3]:
			var space: String = ["-2,0", "-1,0", "0,0"][index - 1]
			assert_eq(line[index], MapLayout.center_of(space, map.camera), space)
	map._wagon_info.close()
	assert_eq(_lines(map).size(), 0)


## A drawn frame paints each line in the colour of the Wagon's owner.
func test_wagon_paths_are_painted_in_the_owners_colour() -> void:
	var map := RecordingMap.new()
	map.clock = ServerClock.new()
	add_child_autofree(map)
	_wagon_map(map)
	await wait_process_frames(2)
	map.line_colors.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	var own := GamePalette.player_color(map.view.seat)
	# Every frame paints them again, so only the first three are looked at.
	var painted := map.line_colors.slice(0, 3)
	assert_eq(painted, [own, own, GamePalette.player_color(2)] as Array[Color])


## The line starts where the cart is drawn once the step is over, follows a new view, stays for a
## Wagon waiting for a fight and goes when the Wagon is no longer in the view (another seat's once
## out of sight).
func test_wagon_path_follows_the_wagon() -> void:
	var map := _wagon_map()
	assert_eq(_lines(map)[0].size(), 4)
	var moved := _lines(map, 1000)[0]
	assert_eq(moved.size(), 3, "the space it left is dropped")
	var radius := map.camera.hex_size
	var cart := MapLayout.center_of("-2,0", map.camera) + MapView.WAGON_OFFSET * radius
	assert_eq(moved[0], cart)
	var next := _wagon_map().view
	next.wagons[0].travel.destination = "-1,0"
	next.wagons[0].travel.waiting = true
	next.wagons.resize(1)
	map.view = next
	var lines := _lines(map, 5000)
	assert_eq(lines.size(), 1, "the others are gone")
	assert_eq(lines[0].size(), 3, "a waiting Wagon is still in the space it left")
	assert_eq(lines[0][-1], MapLayout.center_of("-1,0", map.camera))


## A Wagon on its last step is at its destination when that step ends: no line is left.
func test_wagon_path_ends_at_the_destination() -> void:
	var map := _wagon_map()
	for wagon in map.view.wagons:
		wagon.travel.destination = "-2,0"
	assert_eq(_lines(map)[0].size(), 2)
	assert_eq(_lines(map, 1000).size(), 0)


## The path goes round by the roads as the view has them: a damaged road on the direct way sends it
## along the better one.
func test_wagon_route_uses_the_view_road_conditions() -> void:
	var view := GameView.new()
	view.spaces.assign(["0,0", "1,0", "2,0", "0,1", "1,1"])
	view.terrain = { "2,0": "forest" }
	for pair: Array in [["1,0", "2,0"], ["1,0", "1,1"], ["1,1", "2,0"]]:
		var edge := GameView.Edge.new()
		edge.from_space = pair[0]
		edge.to_space = pair[1]
		edge.road_condition = 100.0
		view.edges.append(edge)
	var wagon := GameView.Wagon.new()
	wagon.travel = GameView.Travel.new()
	wagon.travel.from_space = "0,0"
	wagon.travel.to_space = "1,0"
	wagon.travel.arrives_at = 1000
	wagon.travel.destination = "2,0"
	assert_eq(Array(RouteFinder.wagon_route(view, wagon, 0)), ["0,0", "1,0", "2,0"])
	view.edges[0].road_condition = 10.0
	assert_eq(Array(RouteFinder.wagon_route(view, wagon, 0)), ["0,0", "1,0", "1,1", "2,0"])


## On the game screen the tapped Wagon gets a path, one's own or another seat's, and tapping
## elsewhere takes it away.
func test_game_screen_draws_the_tapped_wagons_path() -> void:
	var store := SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	store.write("acc-1", "tok-1")
	var api := FakeApiClient.new()
	api.queue(ApiResult.success(200, _body()))
	var session := Session.new(api, store)
	session.load_saved()
	var entry := GameEntry.new()
	entry.game_id = "g1"
	entry.seat_count = 3
	var screen := GameScreen.new()
	screen.service = GameService.new(session)
	screen.entry = entry
	add_child_autofree(screen)
	screen.set_process(false)
	screen.refresh_now()
	var map := screen._map
	assert_eq(map.shown_wagons().size(), 0)
	for space: String in ["-1,0", "0,0"]:
		screen._on_space_tapped(space)
		var shown := map.shown_wagons()
		assert_eq(shown.size(), 1, space)
		var line := map.wagon_route_points(shown[0], map.camera, map.camera.hex_size, NOW)
		assert_gt(line.size(), 1, space)
	screen._on_space_tapped("-3,0")
	assert_eq(map.shown_wagons().size(), 0)
