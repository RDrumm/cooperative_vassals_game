class_name MapMarkers
extends RefCounted
## What the map shows inside each hex, worked out from the view alone: one disc per unit, and per
## Builder away from its own hold, that the view contains (own, then allied, then enemy), where
## each disc sits, short names and the intel text. Offsets are in hex sizes from the hex's centre.
## Nothing here guesses at anything the view does not contain.

enum Faction { OWN, ALLY, ENEMY }

## The most discs drawn in one hex; with more, the last place says how many are not drawn.
const MAX_DISCS := 6
const DISCS_PER_ROW := 3
const COLUMN_STEP := 0.56
const SINGLE_ROW_Y := -0.02
const FIRST_ROW_Y := -0.25
const SECOND_ROW_Y := 0.2
const KIND_NAMES: Dictionary[String, String] = {
	"soldier": "Sld",
	"scout": "Sct",
}
## A Builder is no unit, so its name stands apart.
const BUILDER_NAME := "Bld"
## The one kind of enemy so far (Milestone 6).
const ENEMY_NAME := "Rdr"


class Marker:
	extends RefCounted
	var faction: Faction = Faction.OWN
	var space: String = ""
	var offset := Vector2.ZERO
	var label: String = ""
	## Null for an enemy and for the "+N" place.
	var unit: GameView.Unit = null
	## Null for a unit and for the "+N" place.
	var enemy: GameView.Enemy = null
	## The seat of the Builder shown here (#530), or -1 for anything else. A Builder is no unit: it
	## cannot be selected.
	var builder_seat: int = -1
	var builder_travel: GameView.Travel = null

	## The step of the unit or Builder shown here, or null when it stands or is neither.
	func travel() -> GameView.Travel:
		return unit.travel if unit != null else builder_travel


## "Sct" for a scout; a kind the client does not know is shortened the same way.
static func kind_name(kind: String) -> String:
	return KIND_NAMES.get(kind, kind.left(3).capitalize())


## What to call a space that is a hold, town, market or the capital: a town by its name alone
## (#457), whoever owns it, the others as the viewer's own seat sees them ("your hold",
## "Seat 2's hold", "the market"); "" for any other space.
static func place_name(view: GameView, space: String) -> String:
	for holder: int in view.holds:
		if view.holds[holder] == space:
			if holder == view.seat:
				return "your hold"
			return "%s's hold" % GameEntry.seat_label(holder)
	if view.towns.has(space):
		return view.town_names[space]
	if space == view.market:
		return "the market"
	if view.capital.has(space):
		return "the capital"
	return ""


## The seat number written on a town: the one it is reserved for while it is unclaimed (the viewer's
## own too, #505); -1 for a claimed one, which its owner's colour alone marks (#589).
static func town_number(view: GameView, space: String) -> int:
	if view.towns[space] != GameView.UNCLAIMED:
		return -1
	return view.town_reserved[space]


## A space for the order row: its place name, or its hex id when it has none.
static func space_label(view: GameView, space: String) -> String:
	var name := place_name(view, space)
	return space if name.is_empty() else name


## The name, as `place_name` gives it, of the town or seat's hold the fewest hexes from `space`
## (#458); on a tie the viewer's own hold or town first, then by name. "" when the view has none.
static func nearest_place(view: GameView, space: String) -> String:
	if not MapLayout.has_space(space):
		return ""
	var places: Array[String] = []
	places.assign(view.towns.keys() + view.holds.values())
	var from := MapLayout.hex_of(space)
	var best := ""
	var best_distance := 0
	var best_own := false
	for place in places:
		var name := place_name(view, place)
		var distance := MapLayout.hex_distance(from, MapLayout.hex_of(place))
		var own: bool = view.hold_of(view.seat) == place or view.towns.get(place) == view.seat
		var better := best.is_empty() or distance < best_distance
		if not better and distance == best_distance:
			if own != best_own:
				better = own
			else:
				better = name.naturalnocasecmp_to(best) < 0
		if better:
			best = name
			best_distance = distance
			best_own = own
	return best


## Every disc to draw, hex by hex.
static func for_view(view: GameView) -> Array[Marker]:
	var by_space: Dictionary[String, Array] = { }
	for unit in view.own_units:
		_add(by_space, _unit_marker(Faction.OWN, unit, kind_name(unit.kind)))
	for unit in view.ally_units:
		var label := "%s %d" % [kind_name(unit.kind), unit.seat]
		_add(by_space, _unit_marker(Faction.ALLY, unit, label))
	_add_builders(by_space, view)
	for enemy in view.enemies:
		var marker := Marker.new()
		marker.faction = Faction.ENEMY
		marker.space = enemy.space
		marker.label = ENEMY_NAME
		marker.enemy = enemy
		_add(by_space, marker)
	var all: Array[Marker] = []
	for space: String in by_space:
		var here: Array = by_space[space]
		if here.size() > MAX_DISCS:
			var more := Marker.new()
			var last_shown: Marker = here[MAX_DISCS - 2]
			more.faction = last_shown.faction
			more.space = space
			more.label = "+%d" % (here.size() - (MAX_DISCS - 1))
			here = here.slice(0, MAX_DISCS - 1)
			here.append(more)
		for index in here.size():
			var marker: Marker = here[index]
			marker.offset = disc_offset(index, here.size())
			all.append(marker)
	return all


## A Soldier that has lost health (#421).
static func is_wounded(unit: GameView.Unit) -> bool:
	return unit.health >= 0 and unit.health < unit.max_health


## The spaces where the view shows a running fight, each once.
static func fight_spaces(view: GameView) -> Array[String]:
	var spaces: Array[String] = []
	for units: Array[GameView.Unit] in [view.own_units, view.ally_units]:
		for unit in units:
			if unit.fighting and not spaces.has(unit.space):
				spaces.append(unit.space)
	for enemy in view.enemies:
		if enemy.fighting and not spaces.has(enemy.space):
			spaces.append(enemy.space)
	return spaces


## The spaces the seat's own Builders are repairing, each once (#451). The view says this for own
## Builders alone, so another seat's repair is never shown.
static func repair_spaces(view: GameView) -> Array[String]:
	var spaces: Array[String] = []
	for builder in view.own_builders:
		if not builder.repair_space.is_empty() and not spaces.has(builder.repair_space):
			spaces.append(builder.repair_space)
	return spaces


## How many discs are drawn in `space`, the "+N" one included.
static func disc_count(view: GameView, space: String) -> int:
	var count := 0
	for marker in for_view(view):
		if marker.space == space:
			count += 1
	return count


## The seat's own destroyed bearers.
static func lost_bearers(view: GameView) -> Array[GameView.OwnBearer]:
	var lost: Array[GameView.OwnBearer] = []
	for bearer in view.own_bearers:
		if bearer.state == "lost":
			lost.append(bearer)
	return lost


## The line under the lost bearers: how long until each is due back, at `server_ms`, in whole
## minutes rounded up (at least one); "" when the server names no time.
static func lost_bearer_text(view: GameView, server_ms: int) -> String:
	var times: Array[String] = []
	for bearer in lost_bearers(view):
		if bearer.returns_at >= 0:
			times.append(ServerClock.format_left(bearer.returns_at - server_ms))
	return "" if times.is_empty() else "back %s" % ", ".join(times)


## Where disc `index` of `count` sits: one centred row of up to three, otherwise two rows.
static func disc_offset(index: int, count: int) -> Vector2:
	var row := index / DISCS_PER_ROW
	var in_row := mini(DISCS_PER_ROW, count - row * DISCS_PER_ROW)
	var x := (index % DISCS_PER_ROW - (in_row - 1) / 2.0) * COLUMN_STEP
	if count <= DISCS_PER_ROW:
		return Vector2(x, SINGLE_ROW_Y)
	return Vector2(x, FIRST_ROW_Y if row == 0 else SECOND_ROW_Y)


## The intel text for one space at `server_ms`, for example "45%", or "" when there is nothing to
## show (the level has drained away). The percent is rounded down, so 100% means full. The map draws
## an arrow beside it for `rising` (the fallback font has no arrow characters).
static func intel_text(entry: GameView.Intel, server_ms: int, view_ms: int) -> String:
	var level := entry.level_at(server_ms, view_ms)
	if level <= 0 and not entry.rising:
		return ""
	return "%d%%" % (level / (GameView.Intel.FULL / 100))


static func intel_is_full(entry: GameView.Intel, server_ms: int, view_ms: int) -> bool:
	return entry.level_at(server_ms, view_ms) >= GameView.Intel.FULL


static func _unit_marker(faction: Faction, unit: GameView.Unit, label: String) -> Marker:
	var marker := Marker.new()
	marker.faction = faction
	marker.space = unit.space
	marker.label = label
	marker.unit = unit
	return marker


## A disc for every own Builder the view places away from its hold (one at its hold, out of sight or
## lost has none) and for every other seat's Builder the view holds.
static func _add_builders(by_space: Dictionary[String, Array], view: GameView) -> void:
	for builder in view.own_builders:
		if builder.state == "at_hold" or builder.state == "lost" or builder.space.is_empty():
			continue
		var marker := Marker.new()
		marker.space = builder.space
		marker.label = BUILDER_NAME
		marker.builder_seat = view.seat
		marker.builder_travel = builder.travel
		_add(by_space, marker)
	for other in view.other_builders:
		var marker := Marker.new()
		marker.faction = Faction.ALLY
		marker.space = other.space
		marker.label = "%s %d" % [BUILDER_NAME, other.seat]
		marker.builder_seat = other.seat
		marker.builder_travel = other.travel
		_add(by_space, marker)


static func _add(by_space: Dictionary[String, Array], marker: Marker) -> void:
	if not by_space.has(marker.space):
		by_space[marker.space] = []
	by_space[marker.space].append(marker)
