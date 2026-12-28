/** Said above a form that the ask box opened with some fields filled in. Nothing was sent; the person still presses the form's button. */
export function FilledNote({ show, button }: { show: boolean; button: string }) {
  return show ? <p className="success" role="note">Started from what you asked. Nothing is sent yet. Check it, fill in the rest, then press {button}.</p> : null;
}
