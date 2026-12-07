extends GutTest
## Covers the message draft when no recipient is on offer. The rest of the draft's behaviour is in
## test_game_model.gd, which is at gdlint's public-method limit.


## A refresh that empties the recipient list leaves no recipient selected, so a written message
## cannot be sent to a seat that is no longer on offer, and it still reports the change.
func test_empty_recipient_list_leaves_no_recipient() -> void:
	var draft := MessageDraft.new()
	draft.offer_recipients([1, 2])
	draft.text = "half written"
	assert_true(draft.can_send())
	assert_true(draft.offer_recipients([]), "emptying the list is a change")
	assert_eq(draft.recipient, -1)
	assert_false(draft.can_send())
