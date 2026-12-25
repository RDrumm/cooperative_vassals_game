class_name GameName
extends RefCounted
## The readable name of a game, made on the device from its id (#399): games have no stored name.
## The id's first two hex digits pick the first word and the next two pick the second (each pair
## is a number from 0 to 255, taken modulo the list's length). Both lengths are powers of two, so
## every word is equally likely. No Godot hashing is involved, so every device and engine version
## gives the same id the same name.
##
## Players know games by these names, so the lists are effectively permanent: reordering them or
## changing a length renames existing games. To drop a word, put another in its place.
##
## No pairing may be offensive. Plain colours and common landforms (Black Forest, Golden Vale) are
## missing to stay clear of real and fictional places, but a few pairings also occur in other games
## ("The Amber Vale", "Ravenmoor") and were kept by the designer's decision (#399). Still check
## every pairing of a new word against real and fictional places.

## 64 openings: descriptions that take "The", then invented family names that do not.
const FIRST_WORDS: Array[String] = [
	"The Amber", "The Russet", "The Tawny", "The Umber",
	"The Ochre", "The Saffron", "The Sable", "The Argent",
	"The Tabarded", "The Cobalt", "The Vermilion", "The Dappled",
	"The Mottled", "The Sedgy", "The Lichened", "The Embered",
	"The Reedy", "The Thistled", "The Brambled", "The Flinty",
	"The Chalky", "The Peaty", "The Loamy", "The Gorsy",
	"The Windworn", "The Rainwashed", "The Snowbound", "The Rimebound",
	"The Moonlit", "The Starlit", "The Dawnlit", "The Hallowed",
	"The Stalwart", "The Gallant", "The Bannered", "The Beaconed",
	"The Kingless", "The Oathbound", "The Clovered", "The Furrowed",
	"Ravenmoor", "Wyrmbell", "Thornmantle", "Owlbanner",
	"Foxhelm", "Hartspur", "Crowlantern", "Wolfsgift",
	"Boarsgarth", "Heronquill", "Drakemantle", "Stagbanner",
	"Rookhelm", "Larkspindle", "Otterspur", "Badgercrown",
	"Mistlebrand", "Briarcrown", "Nettlegar", "Hollygarth",
	"Sedgehorn", "Yewbanner", "Rowanhelm", "Elmlantern",
]
## 32 kinds of land.
const SECOND_WORDS: Array[String] = [
	"Vale", "Reach", "March", "Fen", "Hollow", "Dell", "Wold", "Heath",
	"Weald", "Glen", "Combe", "Fells", "Barrows", "Holt", "Mere", "Tor",
	"Crag", "Lea", "Dale", "Strand", "Fords", "Uplands", "Thicket", "Cairns",
	"Chase", "Bluffs", "Steppe", "Ridings", "Wilds", "Warrens", "Furlongs", "Hythe",
]

const HEX_DIGITS := "0123456789abcdefABCDEF"
## How many of the id's leading characters make the name.
const DIGITS_USED := 4


## The name for `id`, or an empty string when the id does not start with `DIGITS_USED` hex digits.
static func for_id(id: String) -> String:
	if id.length() < DIGITS_USED:
		return ""
	for index in range(DIGITS_USED):
		if not HEX_DIGITS.contains(id[index]):
			return ""
	var first := id.substr(0, 2).hex_to_int() % FIRST_WORDS.size()
	var second := id.substr(2, 2).hex_to_int() % SECOND_WORDS.size()
	return "%s %s" % [FIRST_WORDS[first], SECOND_WORDS[second]]
