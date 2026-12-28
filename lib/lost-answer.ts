import type { ActionState } from "../app/actions/workflow";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/** Around a form's action in the browser. When the connection drops before the answer arrives, the browser throws a TypeError, and React would put
 * "This page didn't load" in place of the whole page: the typed words go, and with them the key that keeps a second send from being stored twice
 * (lib/send-once.ts). Here the form says so in words and stays as it is. A redirect, a refusal and a failure of the server pass through. */
export const orLost = (action: Action, once: boolean): Action => async (state, form) => {
  try { return await action(state, form); }
  catch (error) {
    if (!(error instanceof TypeError) || "digest" in error) throw error;
    return { error: `The connection was lost before an answer came. What you typed is still here. ${once ? "Press the button again; nothing is sent twice."
      : "It may be saved already, so open this page in another tab and look before you press the button again."}` };
  }
};
