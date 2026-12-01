-- CL-003: any community in the "Faculty and staff" category, with or without a template, is limited to faculty.
ALTER TABLE club_proposal ADD CONSTRAINT club_faculty_category_audience CHECK (category_id IS DISTINCT FROM 'faculty' OR audience='faculty');
