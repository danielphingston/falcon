/**
 * Weekly report for one engagement: what moved this week and by whom, every
 * workstep's status and review, open points, what's blocked, progress by
 * person and next week. As an Excel file and as email text to paste.
 */
import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { weekOf, weeklyReport, weeklyReportHtml, weeklyReportSheets, weeklyReportText, type Change, type Snapshot } from "@falcon/core";
import { db } from "../db";
import { useSettings, useToday } from "../lib/hooks";
import { toast } from "../lib/toast";
import { downloadXlsx } from "../lib/xlsx";
import { Icon } from "./Icon";
import { Sheet } from "./ui";

export function WeeklyReportSheet({ snap, engagementId, open, onClose }: { snap: Snapshot; engagementId: string; open: boolean; onClose: () => void }) {
  const settings = useSettings();
  const today = useToday();
  const [day, setDay] = useState(today);
  const changes = useLiveQuery(async (): Promise<Change[]> => (open ? db.changes.toArray() : []), [open]);
  const week = weekOf(day);
  // The report runs to today when the week isn't over.
  const to = week.to > today ? today : week.to;
  const r = useMemo(() => (open && changes ? weeklyReport(snap, changes, engagementId, { from: week.from, to, today, settings }) : null), [open, changes, snap, engagementId, week.from, to, today, settings]);
  const file = r ? `${r.engagement.replace(/[^\w -]+/g, "").trim() || "Engagement"} - weekly report ${week.from}.xlsx` : "";

  const copy = async () => {
    if (!r) return;
    const text = weeklyReportText(r);
    try {
      if ("ClipboardItem" in window) {
        await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([weeklyReportHtml(r)], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
      } else await navigator.clipboard.writeText(text);
      toast({ message: "Email copied: paste it into Outlook or Gmail, and attach the Excel file", tone: "success" });
    } catch {
      toast({ message: "Couldn't copy. Try again with the app in front.", tone: "error" });
    }
  };
  const copyPlain = async () => {
    if (!r) return;
    try {
      await navigator.clipboard.writeText(weeklyReportText(r));
      toast({ message: "Plain text copied", tone: "success" });
    } catch {
      toast({ message: "Couldn't copy.", tone: "error" });
    }
  };

  const h = r?.headline;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Weekly report"
      footer={
        <>
          <button className="btn btn-ghost" onClick={() => void copyPlain()} disabled={!r}>
            Plain text
          </button>
          <div className="flex-1" />
          <button className="btn btn-soft" onClick={() => r && downloadXlsx(file, weeklyReportSheets(r))} disabled={!r}>
            <Icon name="download" size={16} /> Excel
          </button>
          <button className="btn btn-primary" onClick={() => void copy()} disabled={!r}>
            <Icon name="copy" size={16} /> Copy email
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-soft btn-sm" onClick={() => setDay(format(addDays(parseISO(week.from), -7), "yyyy-MM-dd"))} aria-label="Previous week">
            ‹
          </button>
          <span className="text-sm font-semibold">
            {format(parseISO(week.from), "d MMM")} – {format(parseISO(to), "d MMM yyyy")}
          </span>
          <button className="btn btn-soft btn-sm" disabled={week.to >= today} onClick={() => setDay(format(addDays(parseISO(week.from), 7), "yyyy-MM-dd"))} aria-label="Next week">
            ›
          </button>
          {week.from !== weekOf(today).from && (
            <button className="btn btn-ghost btn-sm" onClick={() => setDay(today)}>
              This week
            </button>
          )}
        </div>
        {r && h && (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                [`${h.closed}/${h.applicable}`, `steps closed (${h.pct}%)`],
                [h.movedThisWeek, "updates this week"],
                [h.openPoints, "open review points"],
                [h.blocked, "waiting on the client"],
              ].map(([n, l]) => (
                <div key={String(l)} className="rounded-xl bg-[var(--surface-2)] px-3 py-2">
                  <p className="text-lg font-semibold">{n}</p>
                  <p className="text-xs muted">{l}</p>
                </div>
              ))}
            </div>
            <Part title="Done this week" empty="No status changes this week.">
              {r.movement.map((m, i) => (
                <li key={i}>
                  <span className="muted">{format(parseISO(m.date), "EEE d MMM")}</span> · {m.workpaper}
                  {m.steps && <span className="muted"> ({m.steps})</span>} · <b>{m.what}</b> · {m.by}
                </li>
              ))}
            </Part>
            <Part title="Progress by person" empty="No steps assigned.">
              {r.people.map((p) => (
                <li key={p.person}>
                  <b>{p.person}</b>: {p.closed}/{p.steps} closed · {p.inReview} in review · {p.withThem} in progress · {p.notStarted} not started
                  {p.pointsOwed ? ` · ${p.pointsOwed} points to clear` : ""}
                </li>
              ))}
            </Part>
            <Part title="Waiting on the client" empty="Nothing blocked.">
              {r.blocked.map((b, i) => (
                <li key={i}>
                  {b.number} {b.step} <span className="muted">({b.owner})</span>: {b.waitingFor}
                  {b.days && <span className="muted"> · {b.days} days</span>}
                </li>
              ))}
            </Part>
            <Part title="Next week" empty="Nothing scheduled yet.">
              {r.nextWeek.map((n, i) => (
                <li key={i}>
                  {n.kind}: {n.item}
                  {n.who && <span className="muted"> · {n.who}</span>}
                  {n.due && <span className="muted"> · {format(parseISO(n.due), "d MMM")}</span>}
                </li>
              ))}
            </Part>
            <p className="text-xs muted">
              The Excel file also has every workstep's status and review, and all {h.openPoints} open review points. “Done this week” comes from this device's history and the records' dates: changes made on
              another device may show without their exact day.
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}

function Part({ title, empty, children }: { title: string; empty: string; children: React.ReactNode[] }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children.length ? <ul className="list-disc space-y-0.5 pl-5 text-sm">{children}</ul> : <p className="text-sm muted">{empty}</p>}
    </div>
  );
}
