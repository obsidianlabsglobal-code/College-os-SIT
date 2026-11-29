// ID-009: a member whose access in an institution is suspended (db/215) holds no workspace there until it is lifted.
// SQL fragment for membership checks; the arguments are SQL expressions for the institution and the account.
export const notSuspendedSql = (institution: string, account: string) =>
  `NOT EXISTS (SELECT 1 FROM account_suspension sus WHERE sus.institution_id=${institution} AND sus.account_id=${account} AND sus.lifted_at IS NULL)`;
