// AD-005: the name staff see for a student in one college. When a name correction for this college has been approved
// (record_name, written only on approval), that corrected name is shown; otherwise the sign-in account's name is shown.
// The shared sign-in account's own name is never changed, and one college's corrected name is never shown in another college.
// Staff rosters use this so teachers and offices act on the same name as the student record.

/**
 * SQL expression for a student's display name in one college.
 * `institution` and `account` are trusted SQL expressions (a column such as `r.institution_id` or a parameter such as `$1`),
 * never user input. `fallback` is the name used when no approved correction exists (the account name by default).
 */
export const studentName = (institution: string, account: string, fallback = "u.name") =>
  `coalesce((SELECT rn.name FROM record_name rn WHERE rn.institution_id=${institution} AND rn.account_id=${account}),${
    fallback === "u.name" ? accountName(institution, account) : fallback})`;

// A student who signed in by email code has a blank account name until approved (9 Dec: teachers saw rows with no name
// on the attendance roll). The name they typed when asking to join this college is the next best, then the account name.
const accountName = (institution: string, account: string) => `coalesce(nullif(btrim(u.name),''),
  (SELECT sr.name FROM signup_request sr WHERE sr.institution_id=${institution} AND sr.account_id=${account} ORDER BY sr.created_at DESC LIMIT 1),u.name)`;
