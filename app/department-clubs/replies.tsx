import Link from "next/link";
import { viewerLocale } from "../../lib/locale-format";
import { workspaceQuery, type Scope } from "../../lib/scope";
import type { DepartmentNote, DepartmentReplyPage } from "../../lib/club-departments";

export function DepartmentReplies({note,current,base,page}:{note:DepartmentNote;current:Scope;base:string;page:DepartmentReplyPage}) {
  const date=new Intl.DateTimeFormat(viewerLocale(),{dateStyle:"medium",timeStyle:"short",timeZone:"UTC"});
  const selected=page.note===note.id ? page.replyPage : 1;
  const href=(n:number)=>`${base}?${workspaceQuery(current)}&note=${note.id}&replyPage=${n}#department-note-${note.id}`;
  return <div className="stack">
    <ul className="items" aria-label="Recorded replies">{note.replies.slice(0,10).reverse().map(reply=><li key={reply.id}>
      <p className="prose-text">{reply.body}</p><span className="meta">{reply.author} · <time dateTime={reply.created_at}>{date.format(new Date(reply.created_at))} UTC</time></span>
    </li>)}</ul>
    {!note.replies.length && <p className="meta">{selected>1 ? "No replies on this page." : "No replies yet."}</p>}
    {(selected>1 || note.replies.length>10) && <nav className="row" aria-label="Reply pages">
      {selected>1 && <><Link href={href(1)}>Latest replies</Link><Link href={href(selected-1)}>Newer replies</Link></>}
      <span>Reply page {selected}</span>
      {note.replies.length>10 && <Link href={href(selected+1)}>Earlier replies</Link>}
    </nav>}
  </div>;
}
