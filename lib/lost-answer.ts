
const lostAnswer = (once: boolean) => `The connection was lost before an answer came. What you typed is still here. ${once ? "Press the button again; nothing is sent twice."
  : "It may be saved already, so open this page in another tab and look before you press the button again."}`;

/** Around a form's action in the browser. When the connection drops before the answer arrives, the browser throws a TypeError, and React would put
 * "This page didn't load" in place of the whole page: the typed words go, and with them the key that keeps a second send from being stored twice
 * (lib/send-once.ts). Here the form says so in words and stays as it is. A redirect, a refusal and a failure of the server pass through. */
export const orLost = <S extends { error?: string }>(action: (state: S, form: FormData) => Promise<S>, once: boolean) => async (state: S, form: FormData): Promise<S> => {
  try { return await action(state, form); }
  catch (error) {
    if (!(error instanceof TypeError) || "digest" in error) throw error;
    return { error: lostAnswer(once) } as S;
  }
};

/** The same for a button that sends without a form: what it gives back in place of the answer. */
export const noAnswer = (error: unknown): { error?: string; message?: string } => {
  if (!(error instanceof TypeError) || "digest" in error) throw error;
  return { error: "The connection was lost before an answer came. Check your connection and press the button again." };
};
