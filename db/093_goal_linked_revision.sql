-- PL-006: revision uses the existing private planner, with an optional goal from the same student.
ALTER TABLE learning_goal ADD UNIQUE (institution_id, student_id, id);
ALTER TABLE study_block ADD COLUMN goal_id uuid;
ALTER TABLE study_block ADD FOREIGN KEY (institution_id, student_id, goal_id)
  REFERENCES learning_goal (institution_id, student_id, id);
