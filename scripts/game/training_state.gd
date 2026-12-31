class_name TrainingState
extends RefCounted
## The seat's own training at its hold (#508), as the view's `training` has it: what each unit
## costs and how long it takes, how long the queue may be and who is in it.


## What one kind of unit costs and how long it takes.
class Offer:
	extends RefCounted
	## "soldier" or "scout".
	var kind: String = ""
	var duration_ms: int = 0
	## The goods it costs, without those it costs none of.
	var cost: Array[GameView.Cargo] = []


## One queued unit; the first is in training, the others wait their turn.
class Job:
	extends RefCounted
	var id: String = ""
	var kind: String = ""
	## The game time it is done, or -1 while it waits.
	var finishes_at: int = -1


## The most units the queue holds, the one in training included.
var limit: int = 0
var offers: Array[Offer] = []
var queue: Array[Job] = []


func is_full() -> bool:
	return queue.size() >= limit


## What `supply` lacks of `offer`'s cost, in the cost's order; empty when it can be paid.
static func shortfall(offer: Offer, supply: Array[GameView.Supply]) -> Array[GameView.Cargo]:
	var lacking: Array[GameView.Cargo] = []
	for price in offer.cost:
		var held := 0
		for entry in supply:
			if entry.good == price.good:
				held = entry.amount
		if held >= price.amount:
			continue
		var short := GameView.Cargo.new()
		short.good = price.good
		short.amount = price.amount - held
		lacking.append(short)
	return lacking


## The view's `training` (`limit`, `units` and `queue`), or null when it is not that.
static func parse(value: Variant) -> TrainingState:
	if not value is Dictionary:
		return null
	var data: Dictionary = value
	if not (GameView.is_num(data.get("limit")) and data.get("units") is Array):
		return null
	if not data.get("queue") is Array:
		return null
	var state := TrainingState.new()
	state.limit = int(data["limit"])
	var units: Array = data["units"]
	for raw: Variant in units:
		var offer := _parse_offer(raw)
		if offer == null:
			return null
		state.offers.append(offer)
	var jobs: Array = data["queue"]
	for raw: Variant in jobs:
		var job := _parse_job(raw)
		if job == null:
			return null
		state.queue.append(job)
	return state


static func _parse_offer(raw: Variant) -> Offer:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("kind") is String and GameView.is_num(data.get("durationMs"))):
		return null
	var offer := Offer.new()
	offer.kind = str(data["kind"])
	offer.duration_ms = int(data["durationMs"])
	if not GameView._parse_cargo(data.get("cost"), offer.cost):
		return null
	return offer


static func _parse_job(raw: Variant) -> Job:
	if not raw is Dictionary:
		return null
	var data: Dictionary = raw
	if not (data.get("id") is String and data.get("kind") is String and data.has("finishesAt")):
		return null
	var finishes: Variant = data["finishesAt"]
	if finishes != null and not GameView.is_num(finishes):
		return null
	var job := Job.new()
	job.id = str(data["id"])
	job.kind = str(data["kind"])
	job.finishes_at = -1 if finishes == null else int(finishes)
	return job
