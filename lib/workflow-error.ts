/** A refusal in plain words, shown to the person as it is. `fields` says which box each problem belongs to, by the box's name in the form. */
export class WorkflowError extends Error {
  readonly fields?: Record<string, string>;
  constructor(message?: string, fields?: Record<string, string>) { super(message); if (fields) this.fields = fields; }
}

/** The page no longer matches what is saved. Said the same way for a record that is gone and for one that belongs to somebody else, so the
 * words never tell a person that another person's record exists. */
export const STALE = "This page is out of date. Refresh and try again.";
export const stale = () => new WorkflowError(STALE);

const who = { student: "a student", faculty: "a teacher", hod: "a department head", admin: "the college office", principal: "the principal",
  transport: "the transport office", driver: "a bus driver" };
/** The step belongs to other roles: say whose it is. */
export function onlyFor(...roles: (keyof typeof who)[]) {
  const names = roles.map(role => who[role]);
  return new WorkflowError(`Only ${names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]} can do this.`);
}
