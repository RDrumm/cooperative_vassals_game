extends GutTest
## Covers own Wagons out of the seat's vision on the client (#586): how the view reads them, that
## they are neither drawn nor tappable and drop out of an open popup and its paths, that one lost
## unseen has a notice but no place, and that the claim's way is drawn in the player's colour.

const GOLDEN := "res://tests/contract/view_seat0.json"
const AWAY_ID := "90000000-0000-4000-8000-000000000004"
const UNSEEN_LOSS_ID := "30000000-0000-4000-8000-0000000000f8"
const NOW := 5000


## Keeps the colours of the routes the buildings layer would dash.
class RecordingBuildings:
	extends MapBuildings

	var colors: Array[Color] = []

	func _draw_route(route: Array[String], color: Color, radius: float) -> void:
		if not route.is_empty():
			colors.append(color)
		super(route, color, radius)


func _body() -> Dictionary:
	return JSON.parse_string(FileAccess.get_file_as_string(GOLDEN))


func _away_entry(body: Dictionary) -> Dictionary:
	var wagons: Dictionary = body["wagons"]
	for entry: Dictionary in wagons["own"]:
		if entry["id"] == AWAY_ID:
			return entry
	return { }


func _unseen_loss(view: GameView) -> GameView.Loss:
	for loss in view.losses:
		if loss.unit_id == UNSEEN_LOSS_ID:
			return loss
	return null


## The away entry is read as where it goes and what it carries, and is not among the Wagons seen.
func test_parses_an_away_wagon() -> void:
	var view := GameView.parse(_body())
	assert_not_null(view)
	assert_eq(view.away_wagons.size(), 1)
	var away := view.away_wagons[0]
	assert_eq(away.id, AWAY_ID)
	assert_eq(away.destination, "-3,0")
	assert_eq(SupplyPanel.cargo_text(away.cargo), "Food 5")
	for wagon in view.wagons:
		assert_ne(wagon.id, AWAY_ID)


## An away entry without a destination or cargo, or not marked true, refuses the view, and so does
## another seat's Wagon without a place.
func test_refuses_a_broken_away_wagon() -> void:
	for key: String in ["id", "away", "destination", "cargo"]:
		var body := _body()
		_away_entry(body)[key] = 7
		assert_null(GameView.parse(body), key)
	var not_away := _body()
	_away_entry(not_away)["away"] = false
	assert_null(GameView.parse(not_away))
	var others := _body()
	var wagons: Dictionary = others["wagons"]
	var theirs: Array = wagons["others"]
	theirs.append({ "id": "w9", "seat": 2, "away": true, "destination": "-3,0", "cargo": [] })
	assert_null(GameView.parse(others))


## An own Wagon away still counts as on its way to where it goes.
func test_an_away_wagon_is_on_its_way() -> void:
	var view := GameView.parse(_body())
	view.wagons.clear()
	assert_true(view.has_own_wagon_to("-3,0"))
	assert_false(view.has_own_wagon_to("0,0"))


## A Wagon that leaves the vision drops out of the popup that showed it, which closes, and out of
## the paths drawn.
func test_a_wagon_leaving_the_vision_loses_its_popup_and_path() -> void:
	var body := _body()
	var map: MapView = autofree(MapView.new())
	map.size = Vector2(360, 300)
	map.view = GameView.parse(body)
	var info := WagonInfo.new()
	map.add_wagon_info(info)
	info.open(map.view, "-1,0", NOW)
	assert_eq(map.shown_wagons().size(), 1)
	var wagons: Dictionary = body["wagons"]
	var own: Array = wagons["own"]
	var seen: Dictionary = own[0]
	own[0] = {
		"id": seen["id"],
		"away": true,
		"destination": "-3,0",
		"cargo": seen["cargo"],
	}
	map.view = GameView.parse(body)
	info.refresh(map.view, NOW)
	assert_false(info.visible)
	assert_eq(map.shown_wagons().size(), 0)
	assert_eq(WagonInfo.ids_in(map.view, "-1,0", NOW), [] as Array[String])


## A Wagon lost out of sight gets a notice with its cargo, no place, no "Show" and no gravestone.
func test_a_wagon_lost_unseen_has_no_place() -> void:
	var view := GameView.parse(_body())
	var loss := _unseen_loss(view)
	assert_not_null(loss)
	assert_eq(loss.space, "")
	var text := LossNotice.notice_text(view, loss, 1)
	assert_string_starts_with(text, "Wagon lost\nwith Stone 4\n")
	view.losses.assign([loss])
	var notice: LossNotice = add_child_autofree(LossNotice.new())
	notice.show_view(view, SeenIds.new())
	assert_true(notice.visible)
	assert_false(notice.show_button().visible)
	assert_true(MapLossMarks.by_space(view, NOW, SeenIds.new()).is_empty())


## The way of the claim's Wagon is dashed in the player's colour.
func test_the_claim_way_is_in_the_players_colour() -> void:
	var map: MapView = add_child_autofree(MapView.new())
	map.size = Vector2(360, 300)
	var buildings := RecordingBuildings.new(map)
	var view := GameView.parse(_body())
	view.seat = 3
	map.view = view
	buildings.claim_route = ["-3,0", "-2,0"]
	map.clock = ServerClock.new()
	await wait_process_frames(2)
	buildings.colors.clear()
	map.queue_redraw()
	await wait_process_frames(1)
	assert_gt(buildings.colors.size(), 0)
	assert_eq(buildings.colors[0], GamePalette.player_color(3))
