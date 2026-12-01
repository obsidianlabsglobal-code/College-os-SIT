-- The automation worker writes the sport inbox notices (team selection, trial decision, team announcement) from
-- lib/automation.ts. Those jobs join sport_team, team_player and team_announcement, which the worker could not read,
-- so every such job failed with permission denied (db_42501) and the student never saw "You were selected for ...".
-- Read-only, like the worker's other notice sources; it changes no data.
GRANT SELECT ON sport_team, team_player, team_announcement TO nexus_worker;
