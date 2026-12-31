class_name BuildingState
extends RefCounted
## The sites and resource buildings a view carries (#506): a part of `GameView`, which parses it
## with `parse`. It also reads the build queue's jobs, and says which building a space could take.

## What stands on each deposit mark; a farm stands on open ground without one.
const MARK_KINDS: Dictionary[String, String] = {
	"fish": "fishery",
	"timber": "lumber_camp",
	"stone": "quarry",
	"ore": "mine",
	"gold": "gold_mine",
}
const FARM := "farm"


## How far a site is, in milliseconds of building.
class Progress:
	extends RefCounted
	var work_done_ms: int = 0
	## -1 while nobody is building.
	var counting_since: int = -1
	## How far the materials there allow, of `total_ms`.
	var cap_ms: int = 0
	var total_ms: int = 0
	## -1 unless it is being built with all its materials there.
	var finishes_at: int = -1

	## The work done at game time `now_ms`.
	func done_at(now_ms: int) -> int:
		if counting_since < 0:
			return work_done_ms
		return maxi(work_done_ms, mini(cap_ms, work_done_ms + now_ms - counting_since))


## A site or building of the viewing seat.
class Own:
	extends RefCounted
	var space: String = ""
	var kind: String = ""
	var built: bool = false
	## False for a site whose Builder has not arrived: the other seats do not see it yet.
	var on_map: bool = false
	## Where its Builder and Wagons stop: `space`, except for a fishery.
	var access: String = ""
	## A site's cost and what of it has arrived.
	var cost: Array[GameView.Cargo] = []
	var arrived: Array[GameView.Cargo] = []
	## A site's progress; null out of the seat's vision.
	var progress: Progress = null
	## What a finished building sends (one entry), and when, or -1 when the server names no time.
	var makes: Array[GameView.Cargo] = []
	var next_wagon_at: int = -1


## Another seat's site or building, on the map for everyone.
class Other:
	extends RefCounted
	var seat: int = 0
	var space: String = ""
	var kind: String = ""
	var built: bool = false


var own: Array[Own] = []
var others: Array[Other] = []


## "lumber camp".
static func kind_name(kind: String) -> String:
	return kind.replace("_", " ")


## The seat's own site or building on `space`, or null.
func own_on(space: String) -> Own:
	for building in own:
		if building.space == space:
			return building
	return null


## The building the seat could ask to put on `space`, or "". It goes by the ground alone, plus, for
## a farm, a town of its own next to it: the server's preview says whether it may really be built.
static func offer_for(view: GameView, space: String) -> String:
	if view == null or not view.spaces.has(space) or _is_place(view, space):
		return ""
	if view.buildings.own_on(space) != null:
		return ""
	if view.buildings.others.any(func(other: Other) -> bool: return other.space == space):
		return ""
	if view.builds.any(
		func(job: GameView.BuildJob) -> bool: return job.kind == "build" and job.space == space
	):
		return ""
	if view.deposits.has(space):
		return MARK_KINDS.get(view.deposits[space], "")
	if view.terrain.get(space, "") != "open":
		return ""
	for town: String in view.towns:
		if view.towns[town] == view.seat and _next_to(town, space):
			return FARM
	return ""


static func _is_place(view: GameView, space: String) -> bool:
	return (
		view.capital.has(space)
		or view.market == space
		or view.holds.values().has(space)
		or view.towns.has(space)
	)


static func _next_to(one: String, other: String) -> bool:
	var step := MapLayout.hex_of(one) - MapLayout.hex_of(other)
	return (absi(step.x) + absi(step.y) + absi(step.x + step.y)) / 2 == 1


## The seat's own `builds`, every job with its id, kind, space, started and paused, and for a
## building job what it builds.
static func parse_jobs(value: Variant, into: Array[GameView.BuildJob]) -> bool:
	if not value is Array:
		return false
	var list: Array = value
	for raw: Variant in list:
		if not raw is Dictionary:
			return false
		var data: Dictionary = raw
		if not (data.get("id") is String and data.get("kind") is String):
			return false
		if not (data.get("space") is String and data.get("started") is bool):
			return false
		if not data.get("paused") is bool:
			return false
		var job := GameView.BuildJob.new()
		job.id = str(data["id"])
		job.kind = str(data["kind"])
		job.space = str(data["space"])
		var started: bool = data["started"]
		var paused: bool = data["paused"]
		job.started = started
		job.paused = paused
		if job.kind == "build":
			if not data.get("building") is String:
				return false
			job.building = str(data["building"])
		into.append(job)
	return true


## `buildings` as `{ own, others }`, or null when it is not of the expected shape.
static func parse(value: Variant) -> BuildingState:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	if not (data.get("own") is Array and data.get("others") is Array):
		return null
	var state := BuildingState.new()
	var own_list: Array = data["own"]
	for raw: Variant in own_list:
		var building := _parse_own(raw)
		if building == null:
			return null
		state.own.append(building)
	var other_list: Array = data["others"]
	for raw: Variant in other_list:
		if not raw is Dictionary:
			return null
		var entry: Dictionary = raw
		if not (GameView.is_num(entry.get("seat")) and entry.get("space") is String):
			return null
		if not (entry.get("kind") is String and entry.get("built") is bool):
			return null
		var other := Other.new()
		other.seat = int(entry["seat"])
		other.space = str(entry["space"])
		other.kind = str(entry["kind"])
		other.built = bool(entry["built"])
		state.others.append(other)
	return state


static func _parse_own(raw: Variant) -> Own:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	for key: String in ["space", "kind", "access"]:
		if not data.get(key) is String:
			return null
	if not (data.get("built") is bool and data.get("onMap") is bool):
		return null
	var building := Own.new()
	building.space = str(data["space"])
	building.kind = str(data["kind"])
	building.access = str(data["access"])
	building.built = bool(data["built"])
	building.on_map = bool(data["onMap"])
	if building.built:
		if not GameView._parse_cargo([data.get("makes")], building.makes):
			return null
		var next: Variant = data.get("nextWagonAt")
		if next != null:
			if not GameView.is_num(next):
				return null
			building.next_wagon_at = int(next)
		return building
	if not GameView._parse_cargo(data.get("cost"), building.cost):
		return null
	if not GameView._parse_cargo(data.get("arrived"), building.arrived):
		return null
	# Always sent for a site; null out of vision.
	if not data.has("progress"):
		return null
	if data["progress"] != null:
		building.progress = _parse_progress(data["progress"])
		if building.progress == null:
			return null
	return building


static func _parse_progress(raw: Variant) -> Progress:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	for key: String in ["workDoneMs", "capMs", "totalMs"]:
		if not GameView.is_num(data.get(key)):
			return null
	for key: String in ["countingSince", "finishesAt"]:
		if not data.has(key) or (data[key] != null and not GameView.is_num(data[key])):
			return null
	var progress := Progress.new()
	progress.work_done_ms = int(data["workDoneMs"])
	progress.cap_ms = int(data["capMs"])
	progress.total_ms = int(data["totalMs"])
	if data["countingSince"] != null:
		progress.counting_since = int(data["countingSince"])
	if data["finishesAt"] != null:
		progress.finishes_at = int(data["finishesAt"])
	return progress
