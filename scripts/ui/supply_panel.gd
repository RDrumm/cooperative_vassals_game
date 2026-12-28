class_name SupplyPanel
extends GridContainer
## The game screen's "Supply" view (#502): every good of the seat's own supply with its amount and
## cap, two to a row so that it fits a phone. It only shows what it is given.


func _init() -> void:
	columns = 2
	size_flags_horizontal = Control.SIZE_EXPAND_FILL


## "Cut stone" for "cut_stone".
static func good_name(good: String) -> String:
	var spaced := good.replace("_", " ")
	return spaced.left(1).to_upper() + spaced.substr(1)


## "Cut stone: 3 / 100".
static func line_text(entry: GameView.Supply) -> String:
	return "%s: %d / %d" % [good_name(entry.good), entry.amount, entry.cap]


## "Food 7, Cut stone 3", as a Wagon carries it (#503).
static func cargo_text(cargo: Array[GameView.Cargo]) -> String:
	var parts: PackedStringArray = []
	for entry in cargo:
		parts.append("%s %d" % [good_name(entry.good), entry.amount])
	return ", ".join(parts)


## Shows `view`'s supply.
func show_view(view: GameView) -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()
	for entry in view.supply:
		var label := Label.new()
		label.text = line_text(entry)
		label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		add_child(label)
