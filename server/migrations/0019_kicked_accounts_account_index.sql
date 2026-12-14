-- The removed-games lookup (#304) reads by account; the primary key (game_id, account_id) does not serve it.
CREATE INDEX kicked_accounts_account_id_idx ON kicked_accounts (account_id);
