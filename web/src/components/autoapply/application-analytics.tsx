// Application analytics tab (local fork addition). Server-rendered; hover
// tooltips are CSS-only, so there is no client JavaScript.
import type { Analytics, Bar } from "@/lib/autoapply/analytics";

const fmtPct = (v: number | null) => (v == null ? "—" : `${v}%`);
const money = (v: number | null) => (v == null ? "—" : `$${Math.round(v / 1000)}K`);

function Tile({ label, value, sub, tone }: { label: string; value: string | number; sub?: string; tone?: "good" | "warn" | "bad" }) {
  const toneCls = tone === "good" ? "text-emerald-800 dark:text-emerald-400" : tone === "warn" ? "text-amber-800 dark:text-amber-400" : tone === "bad" ? "text-red-800 dark:text-red-400" : "text-foreground";
  return (
    <div className="rounded-xl border border-border bg-surface/30 px-4 py-3">
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-0.5 text-2xl font-semibold tabular-nums ${toneCls}`}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-faint">{sub}</div>}
    </div>
  );
}

function Card({ title, sub, children, className = "" }: { title: string; sub?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl border border-border bg-surface/20 p-4 ${className}`}>
      <h2 className="text-sm font-medium text-foreground">{title}</h2>
      {sub && <p className="mt-0.5 text-xs text-faint">{sub}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Horizontal bars, one series (brand colour), value labelled at the end. */
function HBars({ data, empty = "No data yet.", unit = "" }: { data: Bar[]; empty?: string; unit?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  if (!data.length || data.every((d) => d.value === 0)) return <p className="text-xs text-faint">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {data.map((d) => (
        <li key={d.label} className="group grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 text-xs" title={`${d.label}: ${d.value}${unit}${d.note ? ` (${d.note})` : ""}`}>
          <span className="truncate text-muted">{d.label}</span>
          <span className="relative h-3 rounded-r bg-surface/60">
            <span className="absolute inset-y-0 left-0 rounded-r bg-brand transition-opacity group-hover:opacity-80" style={{ width: `${Math.max(d.value ? 2 : 0, (d.value / max) * 100)}%` }} />
          </span>
          <span className="w-8 text-right tabular-nums text-foreground">{d.value}</span>
        </li>
      ))}
    </ul>
  );
}

/** Daily columns for the last 30 days, with a hover tooltip per day. */
function PerDay({ data }: { data: Analytics["perDay"] }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const total = data.reduce((a, d) => a + d.value, 0);
  if (!total) return <p className="text-xs text-faint">No applications sent in the last 30 days.</p>;
  const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div>
      <div className="relative flex h-36 items-end gap-[2px] border-b border-border">
        <span className="absolute -top-1 left-0 text-[10px] text-faint">{max}</span>
        {data.map((d) => (
          <div key={d.date} className="group relative flex h-full flex-1 items-end">
            <div className="w-full rounded-t-[4px] bg-brand group-hover:opacity-80" style={{ height: d.value ? `${Math.max(4, (d.value / max) * 100)}%` : "0" }} />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-[11px] text-foreground shadow-sm group-hover:block">
              {day(d.date)}: <b>{d.value}</b> sent
            </div>
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-faint">
        <span>{day(data[0].date)}</span>
        <span>{day(data[Math.floor(data.length / 2)].date)}</span>
        <span>today</span>
      </div>
    </div>
  );
}

const OUTCOME_TONE: Record<string, string> = {
  Applied: "bg-surface text-muted",
  Responded: "bg-brand/15 text-brand-text",
  Assessment: "bg-brand/15 text-brand-text",
  Interview: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  Offer: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  Hired: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-400",
  Rejected: "bg-red-500/10 text-red-800 dark:text-red-400",
};

export function ApplicationAnalytics({ a }: { a: Analytics }) {
  const t = a.totals;
  const r = a.rates;
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="font-display text-2xl tracking-tight text-landing">Application analytics</h1>
      <p className="mt-1 text-sm text-muted">Everything auto-apply has done: what was scanned, evaluated and sent, what came back, and why some didn&apos;t go through. Outcomes come from the Tracker, so update a job&apos;s status there when an employer replies.</p>

      <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Tile label="Applications sent" value={t.applied} sub={`${t.inProgress} in progress`} tone="good" />
        <Tile label="Apply success" value={fmtPct(r.applySuccess)} sub={`${t.applied} sent · ${t.failed} not sent`} />
        <Tile label="Heard back" value={fmtPct(r.responseRate)} sub={`${t.responses} of ${t.applied}`} />
        <Tile label="Interviews" value={t.interviews} sub={`${fmtPct(r.interviewRate)} of applications`} />
        <Tile label="Need you" value={t.needsYou + t.failed} sub={`${t.needsYou} by hand · ${t.failed} failed`} tone={t.needsYou + t.failed ? "warn" : undefined} />
        <Tile label="Waiting in scanner" value={t.waiting} sub={`${t.rejected} rejected by you`} />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Avg resume match (sent)" value={r.avgMatchApplied == null ? "—" : `${r.avgMatchApplied}%`} />
        <Tile label="Avg AI score (sent)" value={r.avgScoreApplied == null ? "—" : `${r.avgScoreApplied}/5`} />
        <Tile label="Median time to apply" value={r.medianMinutesToApply == null ? "—" : r.medianMinutesToApply < 90 ? `${Math.round(r.medianMinutesToApply)} min` : `${Math.round(r.medianMinutesToApply / 60)} h`} sub="from queued to submitted" />
        <Tile label="Median pay listed (sent)" value={a.pay.listed ? `${money(a.pay.medianLow)}–${money(a.pay.medianHigh)}` : "—"} sub={`${a.pay.listed} of ${t.applied} listed pay`} />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card title="Funnel" sub="How many jobs reached each step.">
          <HBars data={a.funnel} />
        </Card>
        <Card title="Applications sent per day" sub="Last 30 days. Hover a day for its count.">
          <PerDay data={a.perDay} />
        </Card>
        <Card title="Outcomes of sent applications" sub="From the Tracker status of each application.">
          <HBars data={a.outcomes} empty="Nothing sent yet." />
        </Card>
        <Card title="Why applications didn't go through" sub="Failed and apply-by-hand jobs, grouped by reason.">
          <HBars data={a.failReasons} empty="Nothing failed." />
        </Card>
        <Card title="AI evaluation scores" sub="Every job the AI evaluated (1-5).">
          <HBars data={a.scoreDist} empty="Nothing evaluated yet." />
        </Card>
        <Card title="Resume match of sent applications" sub="Keyword match between the job and the resume sent.">
          <HBars data={a.matchDist} empty="Nothing sent yet." />
        </Card>
        <Card title="Skills the jobs asked for that you have" sub="Across sent applications: how many jobs asked for each.">
          <HBars data={a.topSkills} empty="No skills recorded yet." />
        </Card>
        <Card title="Skills the jobs asked for that your resume lacks" sub="Worth adding to a resume if you have them, or learning.">
          <HBars data={a.topGaps} empty="No gaps recorded yet." />
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title="By application system" sub="Sent vs not sent (failed or apply-by-hand) per ATS.">
          {a.byAts.length ? (
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr><th className="py-1 font-medium">ATS</th><th className="py-1 text-right font-medium">Sent</th><th className="py-1 text-right font-medium">Not sent</th><th className="py-1 text-right font-medium">Other</th><th className="py-1 pl-3 font-medium">Success</th></tr>
              </thead>
              <tbody>
                {a.byAts.map((x) => (
                  <tr key={x.ats} className="border-t border-border">
                    <td className="py-1.5 capitalize">{x.ats}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.applied}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.failed}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted">{x.other}</td>
                    <td className="py-1.5 pl-3">
                      <div className="flex items-center gap-2" title={`${x.ats}: ${fmtPct(x.rate)} sent`}>
                        <span className="relative h-2 w-20 rounded-r bg-surface/60"><span className="absolute inset-y-0 left-0 rounded-r bg-brand" style={{ width: `${x.rate ?? 0}%` }} /></span>
                        <span className="tabular-nums">{fmtPct(x.rate)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-faint">No jobs yet.</p>
          )}
        </Card>
        <Card title="By resume" sub="Which resume was sent, its average match, and replies.">
          {a.byResume.length ? (
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr><th className="py-1 font-medium">Resume</th><th className="py-1 text-right font-medium">Sent</th><th className="py-1 text-right font-medium">Avg match</th><th className="py-1 text-right font-medium">Heard back</th></tr>
              </thead>
              <tbody>
                {a.byResume.map((x) => (
                  <tr key={x.resume} className="border-t border-border">
                    <td className="py-1.5">{x.resume.replace(/^[^_]+_[^_]+_/, "").replace(/_/g, " ")}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.applied}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.avgMatch == null ? "—" : `${x.avgMatch}%`}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.responses}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-xs text-faint">Nothing sent yet.</p>
          )}
        </Card>
      </div>

      <Card title={`All sent applications (${a.recent.length})`} sub="Newest first. Click a row's tracker number for the full record." className="mt-4">
        {a.recent.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 font-medium">Date</th><th className="py-1 font-medium">Company · role</th><th className="py-1 font-medium">Resume</th>
                  <th className="py-1 text-right font-medium">Match</th><th className="py-1 text-right font-medium">AI score</th><th className="py-1 pl-3 font-medium">Pay</th><th className="py-1 font-medium">Outcome</th><th className="py-1 text-right font-medium">Tracker</th>
                </tr>
              </thead>
              <tbody>
                {a.recent.map((x) => (
                  <tr key={x.id} className="border-t border-border align-top">
                    <td className="py-1.5 whitespace-nowrap tabular-nums text-muted">{x.date}</td>
                    <td className="py-1.5"><b>{x.company}</b> · {x.title}</td>
                    <td className="py-1.5">{x.resume || "—"}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.match == null ? "—" : `${x.match}%`}</td>
                    <td className="py-1.5 text-right tabular-nums">{x.score == null ? "—" : `${x.score}/5`}</td>
                    <td className="py-1.5 pl-3 text-muted">{x.pay || "—"}</td>
                    <td className="py-1.5"><span className={`rounded-full px-2 py-0.5 ${OUTCOME_TONE[x.outcome] ?? "bg-surface text-muted"}`}>{x.outcome}</span></td>
                    <td className="py-1.5 text-right">{x.tracker ? <a href={`/pipeline/${x.tracker}`} className="text-brand-text hover:underline">#{x.tracker}</a> : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-faint">Nothing sent yet.</p>
        )}
      </Card>
    </div>
  );
}
