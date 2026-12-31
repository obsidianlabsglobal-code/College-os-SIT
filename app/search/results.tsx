import Link from "next/link";
import type { ReactNode } from "react";
import type { AskItem, AskResult } from "../../lib/ask";
import styles from "./ask.module.css";

// The same result list on the Search page (rendered on the server) and in the box that opens from anywhere.
// A bus route or stop is found by the browser's own jump to it, which Next's link does not do, so those are plain links.
export function Row({ item, onChoose, children, tag }: { item: AskItem; onChoose?: (item: AskItem) => void; children?: ReactNode; tag?: string }) {
  const inner = <><span className={styles.rowText}><strong>{item.title}</strong><span className={styles.rowDetail}>{item.detail}</span>
    {item.known.length > 0 && <span className={styles.known}><span className="sr-only">Filled in: </span>{item.known.map(k => <span key={k}>{k}</span>)}</span>}{children}</span>
    {tag && <span className="tag">{tag}</span>}<span className={styles.go} aria-hidden="true">›</span></>;
  const props = { className: styles.result, href: item.href, "data-ask-result": true, "aria-label": [item.title, ...item.known].join(", "), onClick: onChoose && (() => onChoose(item)) };
  return /^\/transport\?.*#/.test(item.href) ? <a {...props}>{inner}</a> : <Link {...props} prefetch={false}>{inner}</Link>;
}

export function Results({ result, onChoose }: { result: AskResult; onChoose?: (item: AskItem) => void }) {
  const kinds = [...new Set(result.records.map(r => r.kind))], answers = [result.answer, result.also].filter(a => a !== null);
  const group = (name: string, items: AskItem[]) => items.length > 0 && <section aria-label={name} className={styles.group}><h3>{name}</h3>
    <ul>{items.map(item => <li key={item.key + item.href}><Row item={item} onChoose={onChoose} /></li>)}</ul></section>;
  return <div className={styles.results}>
    {result.lead && <p className={styles.lead}>{result.lead}</p>}
    {answers.map(answer => <section key={answer.title} aria-label={answer.title} className={styles.answer}><h3>{answer.title}</h3><p className={styles.summary}>{answer.summary}</p>
      {answer.items.length > 0 && <dl>{answer.items.map((x, i) => <div key={i}><dt>{x.title}</dt><dd>{x.detail}</dd></div>)}</dl>}
      <p className="meta">From: {answer.source}.{answer.notes.length > 0 && ` ${answer.notes.join(" ")}`}</p>
      <Link className="button secondary" data-ask-result href={answer.link.href} prefetch={false} onClick={onChoose && (() => onChoose({ key: "answer", title: answer.title, detail: answer.link.label, href: answer.link.href, known: [] }))}>{answer.link.label}</Link></section>)}
    {group("Do", result.do)}{group("Pages", result.pages)}
    {kinds.length > 0 && <section aria-label="Records" className={styles.group}><h3>Records</h3>{kinds.map(kind => <div key={kind} role="group" aria-label={kind}>
      <ul>{result.records.filter(r => r.kind === kind).map(r => <li key={r.key}><Row item={r} tag={kind} onChoose={onChoose} /></li>)}</ul></div>)}</section>}
  </div>;
}
