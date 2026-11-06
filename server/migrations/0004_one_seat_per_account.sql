-- An account holds at most one seat per game (decided by the designer). Seats with no account yet are unconstrained.
CREATE UNIQUE INDEX seats_one_per_account ON seats (game_id, account_id) WHERE account_id IS NOT NULL;
