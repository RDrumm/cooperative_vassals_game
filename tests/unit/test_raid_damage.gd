extends GutTest
## Covers what the client shows of raids on towns, buildings and build sites (#507): reading
## `map.damagedPlaces` and the `raid` loss, the badge on a damaged town or building, the repair
## strip for the player's own ones, the build queue's words, the town's and building's words, and
## the loss notice, which names what a raid took and leaves no gravestone.

const STORE_PATH := "user://test_raid_damage.json"
const SEEN_PATH := "user://test_raid_damage_seen.json"
const GOLDEN := "res://tests/contract/view_seat0.json"
## In the golden view: the seat's own town, half damaged, on a damaged road.
const TOWN := "-2,0"
## The seat's own finished farm.
const FARM := "-1,0"
## The seat's own quarry site.
const SITE := "-2,0"

var _store: SessionStore


## A map that notes the damage badges it draws, and still draws them.
class RecordingMap:
	extends MapView

	var badges: Array[String] = []

	func _draw_damaged_place(space: String, at: Vector2, badge: float, stopped: bool) -> void:
		badges.append("%s %s" % [space, stopped])
		super(space, at, badge, stopped)


func before_each() -> void:
	_store = SessionStore.new(ServerConfig.DEFAULT_URL, STORE_PATH)
	_store.write("acc-1", "tok-1")
	DirAccess.remove_absolute(SEEN_PATH)


func after_each() -> void:
	_store.clear()
	DirAccess.remove_absolute(STORE_PATH + ".tmp")
	DirAccess.remove_absolute(SEEN_PATH)


func _golden() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


## The golden view with these damaged towns and buildings and these spaces with a damaged road.
func _body(places: Array, roads: Array = []) -> Dictionary:
	var body := _golden()
	var map: Dictionary = body["map"]
	map["damagedPlaces"] = places
	map["damaged"] = roads
	return body


func _place(space: String, kind: String, level: int) -> Dictionary:
	return { "space": space, "kind": kind, "level": level, "maxLevel": 2 }


func _parsed(places: Array, roads: Array = []) -> GameView:
	return GameView.parse(_body(places, roads))


func _raid_loss(view: GameView) -> GameView.Loss:
	for loss in view.losses:
		if loss.kind == "raid":
			return loss
	return null


## The golden damaged town is read with its level, and the golden raid loss with what was taken,
## from what and where. Guards the client against dropping either new part of the view.
func test_damaged_places_and_the_raid_loss_are_read() -> void:
	var view := GameView.parse(_golden())
	var place := DamageState.place_on(view, TOWN)
	assert_eq([place.kind, place.level, place.max_level], ["town", 1, 2])
	assert_false(place.is_stopped())
	var loss := _raid_loss(view)
	assert_eq([loss.space, loss.robbed_from, loss.lost_at], [TOWN, "town", 4700])
	assert_eq(SupplyPanel.cargo_text(loss.cargo), "Gold 1, Food 2")


## A raid loss without its goods, its source or a space refuses the whole view, as does a view
## without `damagedPlaces`.
func test_a_bad_raid_loss_is_refused() -> void:
	for key: String in ["cargo", "from", "space"]:
		var body := _golden()
		var losses: Array = body["losses"]
		var loss: Dictionary = losses.back()
		assert_eq(loss["kind"], "raid")
		loss.erase(key)
		assert_null(GameView.parse(body), key)
	var bare := _golden()
	var map: Dictionary = bare["map"]
	map.erase("damagedPlaces")
	assert_null(GameView.parse(bare))


## Only the seat's own town or finished building is offered for repair, the road for anyone: not
## another seat's town or building, and never a build site.
func test_what_the_seat_may_repair() -> void:
	var own := _parsed([_place(TOWN, "town", 1)], [TOWN])
	assert_eq(DamageState.repairable(own, TOWN), PackedStringArray(["town", "road"]))
	var farm := _parsed([_place(FARM, "building", 2)])
	assert_eq(DamageState.repairable(farm, FARM), PackedStringArray(["farm"]))
	var other := _parsed([_place("2,-2", "building", 1)], ["0,1"])
	assert_eq(DamageState.repairable(other, "2,-2"), PackedStringArray())
	assert_eq(DamageState.repairable(other, "0,1"), PackedStringArray(["road"]))
	var site := _parsed([_place("3,0", "building", 1)])
	assert_eq(DamageState.repairable(site, "3,0"), PackedStringArray(), "a site is never repaired")
	var theirs := _body([_place(TOWN, "town", 1)])
	theirs["seat"] = 1
	assert_eq(DamageState.repairable(GameView.parse(theirs), TOWN), PackedStringArray())


## The strip says what is damaged and how badly, and closes where only another's place is damaged.
func test_the_repair_strip_names_the_damage() -> void:
	var strip := RepairStrip.new()
	add_child_autofree(strip)
	var view := _parsed([_place(TOWN, "town", 1)], [TOWN])
	# The golden queue has this repair, which would keep the strip closed (#589).
	view.builds.clear()
	strip.open(view, TOWN)
	assert_true(strip.visible)
	assert_string_starts_with(strip.text(), "Damaged town and road: ")
	strip.open(_parsed([_place(FARM, "building", 2)]), FARM)
	assert_string_starts_with(strip.text(), "Fully damaged farm: ")
	var road := _parsed([], ["0,1"])
	road.builds.clear()
	strip.open(road, "0,1")
	assert_string_starts_with(strip.text(), "Damaged road: ")
	strip.open(_parsed([_place("2,-2", "building", 2)]), "2,-2")
	assert_false(strip.visible)


## A repair job names what is left to repair on its space, and plainly "Repair" once that is
## nothing, since its Builder goes on for the neighbours.
func test_the_queue_names_the_repair() -> void:
	var view := _parsed([_place(TOWN, "town", 1)])
	var job := GameView.BuildJob.new()
	job.kind = "repair"
	job.space = TOWN
	assert_string_starts_with(BuildPanel.job_text(view, job, 1, 5000), "1. Repair town: ")
	job.space = "0,1"
	assert_string_starts_with(BuildPanel.job_text(view, job, 2, 5000), "2. Repair: ")


## The town panel says refining is slower, or stopped, and says nothing of an undamaged town.
func test_the_town_panel_says_the_town_is_damaged() -> void:
	var panel := TownPanel.new()
	add_child_autofree(panel)
	panel.open(_parsed([_place(TOWN, "town", 1)]), TOWN)
	assert_eq(panel.damage_text(), TownPanel.DAMAGED_TEXT)
	panel.show_view(_parsed([_place(TOWN, "town", 2)]))
	assert_eq(panel.damage_text(), TownPanel.STOPPED_TEXT)
	panel.show_view(_parsed([]))
	assert_eq(panel.damage_text(), "")


## A half damaged building still says what it sends; a fully damaged one says it makes nothing and
## names no next Wagon.
func test_the_building_strip_says_the_building_is_damaged() -> void:
	var view := _parsed([])
	var farm := view.buildings.own_on(FARM)
	var half := DamageState.own_place(_parsed([_place(FARM, "building", 1)]), FARM)
	var lines := BuildingStrip.own_lines(farm, 5000, half)
	assert_eq(lines[1], BuildingStrip.DAMAGED_TEXT)
	assert_eq(lines.size(), 4)
	var full := DamageState.own_place(_parsed([_place(FARM, "building", 2)]), FARM)
	var stopped := BuildingStrip.own_lines(farm, 5000, full)
	assert_eq(stopped, ["Your farm", BuildingStrip.STOPPED_TEXT])
	assert_eq(BuildingStrip.own_lines(farm, 5000).size(), 3)


## The notice says where the raid was and what it took, and a raided build site is named as one.
func test_the_notice_names_what_a_raid_took() -> void:
	var view := GameView.parse(_golden())
	var loss := _raid_loss(view)
	var where := MapMarkers.space_label(view, TOWN)
	var said := "Raid on %s\ntook Gold 1, Food 2\ngame time 0:00:04" % where
	assert_eq(LossNotice.notice_text(view, loss, 1), said)
	loss.robbed_from = "site"
	assert_string_starts_with(LossNotice.notice_text(view, loss, 2), "Raid on your build site at ")
	assert_string_ends_with(LossNotice.notice_text(view, loss, 2), "(1 of 2)")


## On the game screen the raid is the newest notice, and "Show" moves the map to its space.
func test_show_goes_to_the_raided_space() -> void:
	var api := FakeApiClient.new()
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
	screen.loss_seen = SeenIds.new(SEEN_PATH, "acc-1", "g1")
	add_child_autofree(screen)
	await wait_process_frames(3)
	var notice: LossNotice = screen.find_children("*", "PanelContainer", true, false).filter(
		func(node: Node) -> bool: return node is LossNotice
	)[0]
	assert_string_starts_with(notice.text(), "Raid on Marrowford")
	assert_true(notice.show_button().visible)
	notice.show_button().pressed.emit()
	var map: MapView = screen.find_children("*", "Control", true, false).filter(
		func(node: Node) -> bool: return node is MapView
	)[0]
	assert_eq(map.highlight_space, TOWN)


## A raid is no lost unit: no gravestone, and it never counts as a lost claim Wagon.
func test_a_raid_leaves_no_gravestone_and_is_no_lost_wagon() -> void:
	var view := GameView.parse(_golden())
	var loss := _raid_loss(view)
	view.losses = [loss]
	assert_eq(MapLossMarks.by_space(view, loss.lost_at, SeenIds.new()).size(), 0)
	assert_eq(ClaimCommands._lost_wagons(view), [])


## The map badges every damaged town and building, another seat's too, and tells the fully damaged
## one apart.
func test_the_map_badges_damaged_places() -> void:
	var map := RecordingMap.new()
	map.size = Vector2(360, 300)
	map.clock = ServerClock.new()
	map.clock.observe(5000, ServerClock.device_now_ms(), 1.0, true)
	add_child_autofree(map)
	map.view = _parsed([_place(TOWN, "town", 1), _place("2,-2", "building", 2)])
	map.queue_redraw()
	await wait_process_frames(2)
	assert_has(map.badges, "%s false" % TOWN)
	assert_has(map.badges, "2,-2 true")
