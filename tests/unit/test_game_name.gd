extends GutTest
## Covers `GameName` and the game list line built on it (#399): a game's name comes from its id
## alone and stays the same, the lists make enough different names, and an odd id still gets a
## label.


## These ids must keep these names on every device and engine version; a failure here means existing
## games have been renamed.
func test_the_same_id_always_gives_the_same_name() -> void:
	var examples: Dictionary = {
		"00000000-0000-4000-8000-000000000000": "The Amber Vale",
		"0f9e8d7c-6b5a-4321-9fed-cba987654321": "The Embered Furlongs",
		"28011234-0000-4000-8000-000000000000": "Ravenmoor Reach",
		"abcdef12-3456-4789-8abc-def012345678": "Owlbanner Holt",
		"ffffffff-ffff-4fff-bfff-ffffffffffff": "Elmlantern Hythe",
	}
	for id: String in examples:
		assert_eq(GameName.for_id(id), str(examples[id]), id)
		assert_eq(GameName.for_id(id.to_upper()), str(examples[id]), "upper case %s" % id)


## Every word of both lists is reachable and every pairing gives its own name, at least 2,000
## of them, so ids spread over the whole of both lists.
func test_ids_spread_over_at_least_2000_names() -> void:
	var names: Dictionary = { }
	for first in range(256):
		for second in range(256):
			names[GameName.for_id("%02x%02x" % [first, second])] = true
	assert_eq(names.size(), GameName.FIRST_WORDS.size() * GameName.SECOND_WORDS.size())
	assert_true(names.size() >= 2000, "%d names" % names.size())


## Both lengths divide 256, so no word comes up more often than another, and none is listed twice.
func test_word_lists_are_even_and_without_repeats() -> void:
	for words: Array[String] in [GameName.FIRST_WORDS, GameName.SECOND_WORDS]:
		assert_eq(256 % words.size(), 0, "%d words" % words.size())
		var seen: Dictionary = { }
		for word in words:
			seen[word] = true
		assert_eq(seen.size(), words.size())


## An id that cannot make a name is still labelled, by its first characters.
func test_an_id_of_an_unexpected_shape_still_gets_a_label() -> void:
	var labels: Dictionary = {
		"": "Game ",
		"g1": "Game g1",
		"abc": "Game abc",
		"not-a-uuid-at-all": "Game not-a-uu",
		"-1ab5678": "Game -1ab5678",
	}
	for id: String in labels:
		assert_eq(GameName.for_id(id), "", id)
		assert_eq(GameEntry.label_for(id), str(labels[id]), id)


## The list line shows the name, how many seats the game has and which one is the player's.
func test_list_line_shows_name_seats_and_own_seat() -> void:
	var entry := GameEntry.new()
	entry.game_id = "abcdef12-3456-4789-8abc-def012345678"
	entry.seat = 2
	entry.seat_count = 8
	assert_eq(entry.list_text(), "Owlbanner Holt · 8\u00a0players · you\u00a0are\u00a0Seat\u00a02")
	entry.seat = 0
	entry.seat_count = 1
	assert_eq(entry.list_text(), "Owlbanner Holt · 1\u00a0player · you\u00a0are\u00a0Seat\u00a00")
