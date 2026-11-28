import Link from "next/link";
import { workspaceQuery,type Scope } from "../../lib/scope";
import { learningWorkspace } from "../../lib/personal-learning";
import { bankQuestions } from "../../lib/question-bank";
import { offerings } from "../../lib/assignments";
import { ActionForm } from "../forms";
import { learningAction } from "../actions/personal-learning";
import styles from "./additions.module.css";

function Change({actor,id,operation,label}:{actor:Scope;id:string;operation:string;label:string}) {
  return <ActionForm action={learningAction} context={actor} operation={operation} label={label}>
    <input type="hidden" name="id" value={id}/>
  </ActionForm>;
}

export async function LearningAdditions({actor,selected}:{actor:Scope;selected?:string}) {
  const page=selected===undefined?1:/^(?:[1-9]\d{0,3}|10000)$/.test(selected)?Number(selected):0;
  const workspace=await learningWorkspace(actor,page);
  if (!workspace) return null;
  const {goals,plans,practice}=workspace;
  const query=workspaceQuery(actor);
  const teacher=actor.role==="faculty";
  const [questions,courses]=teacher?await Promise.all([bankQuestions(actor),offerings(actor)]):[[],[]];
  const goalSelect=(required:boolean)=><label>Goal<select name="goal" required={required} defaultValue="">
    <option value="">{required?"Choose a goal":"No goal"}</option>
    {goals.slice(0,12).map(goal=><option key={goal.id} value={goal.id}>{goal.title}</option>)}
  </select></label>;
  const url=(number:number)=>`/learning${teacher?"/practice":""}?${query}&planPage=${number}`;
  return <>
    {!teacher && <>
      <section className="panel stack" aria-labelledby="study-plan">
        <h2 id="study-plan">Study and revision plan</h2>
        <div className={styles.schedulers}>{(["study","revision"] as const).map(kind=><details key={kind}><summary>{kind==="study"?"Schedule study":"Schedule goal revision"}</summary>
          <ActionForm action={learningAction} context={actor} operation="plan" label={kind==="study"?"Add study session":"Add revision session"}>
            <input type="hidden" name="kind" value={kind}/>
            <label>Session name<input name="title" maxLength={140} required/></label>
            <label>Date<input name="date" type="date" required/></label>
            <label>Minutes<input name="minutes" type="number" min={5} max={240} defaultValue={25} required/></label>
            {goalSelect(kind==="revision")}
          </ActionForm>
        </details>)}</div>
        {plans.length>0?<ul className="items">{plans.slice(0,12).map(plan=><li key={plan.id} className={styles.record}>
          <strong>{plan.title}</strong><p className="meta">{plan.kind==="revision"?"Revision":"Study"} · <time dateTime={plan.date}>{plan.date}</time> · {plan.minutes} min{plan.goal?` · ${plan.goal}`:""}</p>
          {plan.complete?<p>Complete</p>:<Change actor={actor} id={plan.id} operation="complete-plan" label="Complete session"/>}
        </li>)}</ul>:<p>No sessions on this page.</p>}
      </section>
    </>}
    <section className="panel stack" aria-labelledby="quiz-practice">
      <h2 id="quiz-practice">Course practice</h2>
      {teacher&&questions.some(question=>question.mine)&&courses.length>0&&<details><summary>Publish a question for practice</summary>
        {questions.filter(question=>question.mine).map(question=><details key={question.id}><summary>{question.topic} · v{question.version}</summary>
          <ActionForm action={learningAction} context={actor} operation="publish" label="Publish practice question">
            <input type="hidden" name="question" value={question.id}/><input type="hidden" name="version" value={question.version}/>
            <label>Course offering<select name="offering" required defaultValue=""><option value="" disabled>Choose</option>
              {courses.map(course=><option key={course.id} value={course.id}>{course.label}</option>)}
            </select></label>
            <label>Explanation<textarea name="explanation" maxLength={2000} required/></label>
          </ActionForm>
        </details>)}
      </details>}
      {practice.length>0?<ul className="items">{practice.slice(0,12).map(question=><li key={question.id} className={styles.record}>
        <h3>{question.topic}</h3><p>{question.course}</p><p className="prose-text">{question.prompt}</p>
        {question.answer&&<p className="prose-text">Your answer: {question.answer}</p>}
        {question.explanation&&<p className={`prose-text ${styles.explanation}`}>Explanation: {question.explanation}</p>}
        {teacher?<Change actor={actor} id={question.id} operation="withdraw" label="Withdraw practice question"/>:
          !question.answer&&<ActionForm action={learningAction} context={actor} operation="answer" label="Check answer">
            <input type="hidden" name="id" value={question.id}/><label>Your attempt<textarea name="answer" maxLength={2000} required/></label>
          </ActionForm>}
      </li>)}</ul>:<p>No practice questions on this page.</p>}
    </section>
    {(page!==1||[goals,plans,practice].some(rows=>rows.length>12))&&<nav className="row" aria-label="Learning pages">
      {page!==1&&<Link href={url(page>1&&[goals,plans,practice].some(rows=>rows.length)?page-1:1)}>Previous or first page</Link>}
      {page>0&&page<10000&&[goals,plans,practice].some(rows=>rows.length>12)&&<Link href={url(page+1)}>Next page</Link>}
    </nav>}
  </>;
}
