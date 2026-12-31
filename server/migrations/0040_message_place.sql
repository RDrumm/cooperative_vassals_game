-- A letter may carry one place on the map (#577, design MH-02): the space's id and nothing about the space. Null for
-- a letter without one, those sent before this included. The server checks that it is a space of the game's map.
ALTER TABLE messages ADD COLUMN place text;
