extends GutTest
## Covers which game list entries are skipped for a bad `seatCount`. The rest of the entry's
## behaviour is in test_game_model.gd, which is at gdlint's public-method limit.


## An entry whose `seatCount` is missing or is not a number is skipped, so no game is offered with
## a made-up number of seats, and the good entry beside it is still kept. The two bad shapes are
## parsed separately so that each one is checked on its own.
func test_entry_without_a_numeric_seat_count_is_skipped() -> void:
	var good := { "gameId": "good", "seat": 1, "seatCount": 3 }
	var bad_entries: Dictionary = {
		"not a number": { "gameId": "text", "seat": 0, "seatCount": "3" },
		"missing": { "gameId": "none", "seat": 0 },
	}
	for shape: String in bad_entries:
		var entries := GameEntry.parse_list({ "games": [bad_entries[shape], good] })
		assert_eq(entries.size(), 1, "seatCount %s: only the good entry is kept" % shape)
		if entries.size() == 1:
			assert_eq(entries[0].game_id, "good", "seatCount %s" % shape)
			assert_eq(entries[0].seat_count, 3, "seatCount %s" % shape)
