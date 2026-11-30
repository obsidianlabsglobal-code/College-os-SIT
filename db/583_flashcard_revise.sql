-- PL-007: a student revises their own deck: edit a card's deck, front and back, remove a card, rename a deck.
-- Rows stay private to the student (083); the service checks ownership on every change.
GRANT UPDATE (deck, front, back) ON flashcard TO nexus_app;
GRANT DELETE ON flashcard TO nexus_app;
