-- SL-013: a student may include a club achievement that the club verified (CLUBVERSE club_achievement) in the portfolio.
ALTER TABLE portfolio_item DROP CONSTRAINT portfolio_item_source_check,
  ADD CONSTRAINT portfolio_item_source_check CHECK (source IN ('certificate','milestone','result','participation','club'));
