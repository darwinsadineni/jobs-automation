// Tracker detail: the auto-apply side of an application (local fork addition).
import type { AutoapplyRecord } from "@/lib/autoapply/tracker-record";

const STATUS: Record<string, string> = { submitted: "Submitted", needs_code: "Waiting for email code", failed: "Not submitted", needs_review: "Waiting for review", confirmed: "Queued to submit", submitting: "Submitting", pending: "Not filled yet" };

export function AutoapplyRecordPanel({ r }: { r: AutoapplyRecord }) {
  return (
    <section className="mx-auto mb-6 max-w-5xl rounded-2xl border border-border bg-surface/30 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-wide text-faint">Auto-apply</div>
          <div className="mt-0.5 text-base"><b>{r.company}</b> · {r.title}</div>
          <a href={r.url} target="_blank" rel="noreferrer" className="break-all text-xs text-brand-text hover:underline">{r.url}</a>
        </div>
        <div className="text-right">
          <span className={`rounded-full px-2.5 py-1 text-xs ${r.status === "submitted" ? "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400" : "bg-amber-500/15 text-amber-800 dark:text-amber-400"}`}>{STATUS[r.status] ?? r.status}</span>
          {r.submittedAt && <div className="mt-1 text-xs text-faint">{new Date(r.submittedAt).toLocaleString()}</div>}
          {r.error && r.status !== "submitted" && <div className="mt-1 max-w-xs text-xs text-red-500">{r.error}</div>}
        </div>
      </div>

      {(r.evaluation || r.salary) && (
        <div className="mt-4 rounded-xl border border-border bg-surface/50 p-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {r.evaluation && (
              <span>
                Evaluation: <b>{r.evaluation.score}/5</b> · {r.evaluation.verdict}
              </span>
            )}
            {r.salary && <span className="text-muted">Pay: {r.salary}</span>}
          </div>
          {r.evaluation?.summary && <p className="mt-1 text-sm text-muted">{r.evaluation.summary}</p>}
          {r.evaluation && (r.evaluation.strengths.length > 0 || r.evaluation.gaps.length > 0) && (
            <div className="mt-2 grid gap-2 text-xs md:grid-cols-2">
              <ul className="list-disc pl-4">{r.evaluation.strengths.map((x) => <li key={x}>{x}</li>)}</ul>
              <ul className="list-disc pl-4 text-muted">{r.evaluation.gaps.map((x) => <li key={x}>{x}</li>)}</ul>
            </div>
          )}
        </div>
      )}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <div className="text-sm font-medium">Resume sent</div>
          {r.resume ? (
            <div className="mt-1 text-sm">
              <a href={`/api/autoapply/resume?name=${encodeURIComponent(r.resume)}`} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">{r.resume}</a>
              {r.ranking.length > 1 && <div className="text-xs text-faint">Ranking: {r.ranking.map((x) => `${x.name} ${Math.round(x.score)}`).join(" · ")}</div>}
              {r.resumeReason && <div className="text-xs text-faint">Why: {r.resumeReason}</div>}
            </div>
          ) : (
            <div className="mt-1 text-xs text-faint">Not recorded.</div>
          )}
          <div className="mt-3 flex gap-3 text-xs">
            <a href={`/api/autoapply/shot/${r.id}-before-submit`} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">Form before submit</a>
            <a href={`/api/autoapply/shot/${r.id}-after-submit`} target="_blank" rel="noreferrer" className="text-brand-text hover:underline">Page after submit</a>
          </div>
        </div>
        <div>
          <div className="text-sm font-medium">Skills the job asks for</div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {r.skills.present.map((k) => <span key={`p${k}`} className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-800 dark:text-emerald-400" title="On your resume">{k}</span>)}
            {r.skills.missing.map((k) => <span key={`m${k}`} className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted" title="Not on this resume">{k}</span>)}
            {!r.skills.present.length && !r.skills.missing.length && <span className="text-xs text-faint">Not recorded (applied before skills were saved).</span>}
          </div>
          <div className="mt-1 text-[11px] text-faint">Green: on your resume · grey: asked for, not on it</div>
        </div>
      </div>

      <div className="mt-4">
        <div className="text-sm font-medium">Skills on the resume sent</div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          {r.resumeSkills.map((k) => <span key={`r${k}`} className={`rounded px-1.5 py-0.5 text-[11px] ${r.skills.present.some((p) => p.toLowerCase() === k.toLowerCase()) ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-400" : "bg-surface text-muted"}`}>{k}</span>)}
          {!r.resumeSkills.length && <span className="text-xs text-faint">No skills section found on this resume.</span>}
        </div>
      </div>

      <details className="mt-4" open={r.answers.length > 0}>
        <summary className="cursor-pointer text-sm font-medium">
          Answers submitted ({r.answers.length})
          {r.answersFrom === "draft" && <span className="ml-2 text-xs font-normal text-amber-800 dark:text-amber-400">from the saved draft; the AI may have corrected some before sending</span>}
        </summary>
        {r.answers.length ? (
          <div className="mt-2 max-h-[520px] overflow-auto rounded-lg border border-border">
            <table className="w-full text-left text-sm">
              <thead className="bg-surface/60 text-xs text-muted">
                <tr><th className="px-3 py-1.5 font-medium">Question</th><th className="px-3 py-1.5 font-medium">Answer</th></tr>
              </thead>
              <tbody>
                {r.answers.map((a, i) => (
                  <tr key={i} className="border-t border-border align-top">
                    <td className="px-3 py-1.5">{a.question}{a.required && <span className="text-red-500"> *</span>}</td>
                    <td className="whitespace-pre-wrap px-3 py-1.5">{a.answer}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="mt-1 text-xs text-faint">Not recorded.</p>
        )}
      </details>

      {r.coverLetter && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium">Cover letter</summary>
          <div className="mt-2 whitespace-pre-wrap rounded-lg border border-border bg-surface/50 p-3 text-sm">{r.coverLetter}</div>
        </details>
      )}

      <details className="mt-4" open={!!r.jd && !r.report}>
        <summary className="cursor-pointer text-sm font-medium">Job description</summary>
        {r.jd ? <div className="mt-2 max-h-[480px] overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-surface/50 p-3 text-sm leading-relaxed">{r.jd}</div> : <p className="mt-1 text-xs text-faint">Not saved for this application (applied before descriptions were stored). Open the posting above.</p>}
      </details>
    </section>
  );
}
