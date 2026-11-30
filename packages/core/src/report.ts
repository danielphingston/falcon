/**
 * Weekly engagement report for a manager: what moved this week and by whom,
 * every workstep's status and review, open review points, what's blocked and
 * why, progress by person, and what's next. One engagement at a time.
 *
 * "What moved" comes from the change log (status changes of workpapers in
 * the week) and record timestamps (points raised / cleared). The change log
 * is kept per device, so moves made on another device show by their record
 * dates where those exist; current statuses are always right.
 */
import { addDays, format, parseISO, startOfWeek } from "date-fns";
import { chainView, stepStateLabels, stepsOf, type StepState } from "./chain";
import { daysBetween } from "./dates";
import { cellIds, ME, peopleIndex, pointOwner } from "./people";
import { blockerText, engagementReadiness } from "./readiness";
import type { Change, Settings, WorkPaper } from "./schema";
import { labels } from "./schema";
import type { Snapshot } from "./store";

export interface WeeklyReport {
  engagement: string;
  from: string;
  to: string;
  today: string;
  headline: {
    applicable: number;
    closed: number;
    pct: number;
    inReview: number;
    withPreparer: number;
    notStarted: number;
    movedThisWeek: number;
    closedThisWeek: number;
    openPoints: number;
    blocked: number;
  };
  movement: { date: string; what: string; workpaper: string; steps: string; by: string }[];
  status: { area: string; number: string; step: string; owner: string; status: string; workpaper: string; preparer: string; wpStatus: string; reviewCleared: string; openPoints: number }[];
  points: { workpaper: string; step: string; point: string; owner: string; raised: string; due: string; status: string; days: number }[];
  blocked: { area: string; number: string; step: string; owner: string; waitingFor: string; atClient: string; days: string }[];
  people: { person: string; steps: number; closed: number; inReview: number; withThem: number; notStarted: number; pointsOwed: number }[];
  nextWeek: { kind: string; item: string; who: string; due: string }[];
}

const WHAT: Partial<Record<WorkPaper["status"], string>> = {
  in_progress: "Work started",
  prepared: "Prepared (sent for review)",
  in_review: "Review started",
  points_raised: "Review points raised",
  cleared: "Review cleared",
  final: "Final",
};
const REVIEWER_MOVES = new Set<WorkPaper["status"]>(["in_review", "points_raised", "cleared", "final"]);

/** Monday–Sunday of the week containing `day`. */
export function weekOf(day: string): { from: string; to: string } {
  const mon = startOfWeek(parseISO(day), { weekStartsOn: 1 });
  return { from: format(mon, "yyyy-MM-dd"), to: format(addDays(mon, 6), "yyyy-MM-dd") };
}

export function weeklyReport(
  snap: Snapshot,
  changes: Change[],
  engagementId: string,
  opts: { from: string; to: string; today: string; settings: Pick<Settings, "myName" | "myAliases" | "groupNames"> },
): WeeklyReport {
  const { from, to, today, settings } = opts;
  const inWeek = (iso?: string) => !!iso && iso.slice(0, 10) >= from && iso.slice(0, 10) <= to;
  const e = snap.engagements.find((x) => x.id === engagementId);
  const me = settings.myName && settings.myName !== "Me" ? settings.myName : "Me";
  const people = new Map(snap.people.map((p) => [p.id, p.name]));
  const nameOf = (id: string | undefined) => (!id || id === ME ? me : (people.get(id) ?? "Unknown"));
  const ix = peopleIndex(snap.people, settings);
  const view = chainView(snap, engagementId, today, settings);
  const wps = snap.workpapers.filter((w) => w.engagementId === engagementId);
  const wpById = new Map(wps.map((w) => [w.id, w]));
  const stepNums = (wpId: string) => stepsOf(wpId, snap.planItems).map((s) => s.number || s.text.split("\n")[0].slice(0, 30)).join(", ");
  const wpLabel = (w: Pick<WorkPaper, "ref" | "title">) => `${w.ref} ${w.title}`.trim();
  const points = snap.reviewPoints.filter((p) => p.engagementId === engagementId && !p.private);

  // ----- what moved this week -----
  const moves = new Map<string, WeeklyReport["movement"][number] & { at: string }>();
  for (const c of changes) {
    if (c.undone || c.table !== "workpapers" || !inWeek(c.at)) continue;
    const before = c.before as WorkPaper | null;
    const after = c.after as WorkPaper;
    // Status changes only: a workpaper created at a status (an import, the set-up) isn't a move.
    if (!before || after.engagementId !== engagementId || before.status === after.status || !WHAT[after.status]) continue;
    const w = wpById.get(after.id) ?? after;
    const date = c.at.slice(0, 10);
    // One line per workpaper and move (the last one that day wins).
    moves.set(`${after.id}|${after.status}`, {
      at: c.at,
      date,
      what: WHAT[after.status]!,
      workpaper: wpLabel(w),
      steps: stepNums(after.id),
      by: REVIEWER_MOVES.has(after.status) ? nameOf(w.reviewerId) : nameOf(w.preparerId),
    });
  }
  // From record dates too (moves made on another device, points).
  for (const w of wps)
    if (inWeek(w.finalAt) && !moves.has(`${w.id}|final`)) moves.set(`${w.id}|final`, { at: w.finalAt!, date: w.finalAt!.slice(0, 10), what: WHAT.final!, workpaper: wpLabel(w), steps: stepNums(w.id), by: nameOf(w.reviewerId) });
  const byWp = (list: typeof points) => {
    const m = new Map<string, typeof points>();
    for (const p of list) m.set(p.workpaperId, [...(m.get(p.workpaperId) ?? []), p]);
    return m;
  };
  for (const [wpId, list] of byWp(points.filter((p) => inWeek(p.createdAt)))) {
    const w = wpById.get(wpId);
    if (w && !moves.has(`${wpId}|points_raised`))
      moves.set(`${wpId}|points_raised`, { at: list.map((p) => p.createdAt).sort().at(-1)!, date: list.map((p) => p.createdAt.slice(0, 10)).sort().at(-1)!, what: `${list.length} review point${list.length === 1 ? "" : "s"} raised`, workpaper: wpLabel(w), steps: stepNums(wpId), by: nameOf(list[0].raisedById ?? w.reviewerId) });
  }
  for (const [wpId, list] of byWp(points.filter((p) => p.status === "cleared" && inWeek(p.clearedAt)))) {
    const w = wpById.get(wpId);
    if (w) moves.set(`${wpId}|points_cleared`, { at: list.map((p) => p.clearedAt!).sort().at(-1)!, date: list.map((p) => p.clearedAt!.slice(0, 10)).sort().at(-1)!, what: `${list.length} review point${list.length === 1 ? "" : "s"} cleared`, workpaper: wpLabel(w), steps: stepNums(wpId), by: nameOf(w.preparerId) });
  }
  const movement = [...moves.values()].sort((a, b) => a.at.localeCompare(b.at) || a.workpaper.localeCompare(b.workpaper)).map(({ at: _at, ...m }) => m);

  // ----- full status -----
  const openPts = (wpId?: string) => (wpId ? points.filter((p) => p.workpaperId === wpId && p.status !== "cleared").length : 0);
  const status: WeeklyReport["status"] = [];
  const counts: Record<StepState, number> = { open: 0, wip: 0, to_review: 0, in_review: 0, points_raised: 0, closed: 0, na: 0 };
  for (const g of view.programmes)
    for (const x of g.steps) {
      counts[x.state]++;
      status.push({
        area: g.name,
        number: x.step.number,
        step: x.step.text.split("\n")[0],
        owner: x.step.assignee || "",
        status: stepStateLabels[x.state],
        workpaper: x.wp ? wpLabel(x.wp) : "",
        preparer: x.wp ? nameOf(x.wp.preparerId) : "",
        wpStatus: x.wp ? labels.wpStatus[x.wp.status] : "No workpaper",
        reviewCleared: x.state === "na" ? "N/A" : x.state === "closed" ? "Yes" : x.wp ? "No" : "—",
        openPoints: openPts(x.wp?.id),
      });
    }
  const applicable = status.length - counts.na;

  // ----- open review points -----
  const stepNo = new Map(snap.planItems.map((s) => [s.id, s.number]));
  const openPoints = points
    .filter((p) => p.status !== "cleared")
    .map((p) => {
      const w = wpById.get(p.workpaperId);
      return {
        workpaper: w ? wpLabel(w) : "",
        step: p.planItemId ? (stepNo.get(p.planItemId) ?? "") : "",
        point: p.text.split("\n")[0],
        owner: nameOf(pointOwner(p, w)),
        raised: p.createdAt.slice(0, 10),
        due: p.due ?? "",
        status: labels.reviewPointStatus[p.status],
        days: Math.max(0, daysBetween(p.createdAt.slice(0, 10), today)),
      };
    })
    .sort((a, b) => b.days - a.days);

  // ----- blocked and why -----
  const ready = e ? engagementReadiness(e, snap.planItems, snap.infoRequests, today, (id) => people.get(id)) : undefined;
  const areaOf = new Map(view.programmes.flatMap((g) => g.steps.map((x) => [x.step.id, g.name] as const)));
  const blocked = (ready?.blocked ?? []).map((s) => ({
    area: areaOf.get(s.step.id) ?? s.step.area,
    number: s.step.number,
    step: s.step.text.split("\n")[0],
    owner: s.step.assignee ?? "",
    waitingFor: s.blockers.map(blockerText).join("; "),
    atClient: [...new Set(s.blockers.map((b) => b.from).filter(Boolean))].join(", "),
    days: s.blockers.map((b) => b.daysWaiting).filter((d): d is number => d !== undefined).length ? String(Math.max(...s.blockers.map((b) => b.daysWaiting ?? 0))) : "",
  }));

  // ----- progress by person (names in the plan, resolved) -----
  const per = new Map<string, WeeklyReport["people"][number]>();
  const row = (name: string) => per.get(name) ?? per.set(name, { person: name, steps: 0, closed: 0, inReview: 0, withThem: 0, notStarted: 0, pointsOwed: 0 }).get(name)!;
  for (const g of view.programmes)
    for (const x of g.steps) {
      if (x.state === "na") continue;
      const ids = x.step.assigneeId ? [x.step.assigneeId] : cellIds(x.step.assignee, ix);
      const names = ids.length ? ids.map(nameOf) : [x.step.assignee || "Unassigned"];
      for (const n of names) {
        const r = row(n);
        r.steps++;
        if (x.state === "closed") r.closed++;
        else if (x.state === "to_review" || x.state === "in_review") r.inReview++;
        else if (x.state === "wip" || x.state === "points_raised") r.withThem++;
        else r.notStarted++;
      }
    }
  for (const p of points.filter((x) => x.status !== "cleared")) {
    const o = pointOwner(p, wpById.get(p.workpaperId));
    if (o) row(nameOf(o)).pointsOwed++;
  }

  // ----- next week -----
  const next = { from: format(addDays(parseISO(to), 1), "yyyy-MM-dd"), to: format(addDays(parseISO(to), 7), "yyyy-MM-dd") };
  const inNext = (d?: string) => !!d && d >= next.from && d <= next.to;
  const nextWeek: WeeklyReport["nextWeek"] = [];
  for (const w of wps) if (w.status !== "cleared" && w.status !== "final" && (inNext(w.due) || (w.due && w.due < next.from))) nextWeek.push({ kind: w.due! < next.from ? "Workpaper overdue" : "Workpaper due", item: wpLabel(w), who: nameOf(w.preparerId), due: w.due! });
  for (const g of view.programmes)
    for (const x of g.steps)
      if (x.state === "open" && !x.wp && (x.readiness === "ready" || x.readiness === "canStart")) nextWeek.push({ kind: x.readiness === "ready" ? "Can start: inputs in" : "Can start: some inputs in", item: `${x.step.number} ${x.step.text.split("\n")[0]}`.trim(), who: x.step.assignee ?? "", due: "" });
  for (const p of points) if (p.status !== "cleared" && (inNext(p.due) || (p.due && p.due < next.from))) nextWeek.push({ kind: "Review point due", item: p.text.split("\n")[0], who: nameOf(pointOwner(p, wpById.get(p.workpaperId))), due: p.due! });

  return {
    engagement: e?.name ?? "",
    from,
    to,
    today,
    headline: {
      applicable,
      closed: counts.closed,
      pct: applicable ? Math.round((counts.closed / applicable) * 100) : 0,
      inReview: counts.to_review + counts.in_review,
      withPreparer: counts.wip + counts.points_raised,
      notStarted: counts.open,
      movedThisWeek: movement.length,
      closedThisWeek: movement.filter((m) => m.what === WHAT.cleared || m.what === WHAT.final).length,
      openPoints: openPoints.length,
      blocked: blocked.length,
    },
    movement,
    status,
    points: openPoints,
    blocked,
    people: [...per.values()].sort((a, b) => b.steps - a.steps),
    nextWeek,
  };
}

// ---------- email ----------

const d = (iso: string) => format(parseISO(iso), "d MMM");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function summaryLines(r: WeeklyReport): string[] {
  const h = r.headline;
  return [
    `${h.closed} of ${h.applicable} worksteps closed (${h.pct}%): ${h.inReview} with the reviewer, ${h.withPreparer} with the preparer, ${h.notStarted} not started.`,
    `This week: ${h.movedThisWeek} update${h.movedThisWeek === 1 ? "" : "s"}${h.closedThisWeek ? `, ${h.closedThisWeek} review${h.closedThisWeek === 1 ? "" : "s"} cleared` : ""}.`,
    `${h.openPoints} open review point${h.openPoints === 1 ? "" : "s"}; ${h.blocked} step${h.blocked === 1 ? "" : "s"} waiting on client information.`,
  ];
}

/** Plain-text email (for pasting where tables don't survive). */
export function weeklyReportText(r: WeeklyReport): string {
  const out = [`${r.engagement}: weekly update, ${d(r.from)} – ${d(r.to)}`, "", ...summaryLines(r), ""];
  const section = (title: string, lines: string[], empty: string) => out.push(title, ...(lines.length ? lines : [`  ${empty}`]), "");
  section("Done this week", r.movement.map((m) => `  • ${d(m.date)}: ${m.workpaper}${m.steps ? ` (${m.steps})` : ""} – ${m.what}, ${m.by}`), "No status changes this week.");
  section("Progress by person", r.people.map((p) => `  • ${p.person}: ${p.closed}/${p.steps} closed, ${p.inReview} in review, ${p.withThem} in progress, ${p.notStarted} not started${p.pointsOwed ? `, ${p.pointsOwed} points to clear` : ""}`), "No steps assigned.");
  section("Waiting on the client", r.blocked.map((b) => `  • ${b.number} ${b.step} (${b.owner}): ${b.waitingFor}${b.days ? `, ${b.days} days` : ""}`), "Nothing blocked.");
  section("Open review points", r.points.slice(0, 15).map((p) => `  • ${p.workpaper}: ${p.point} – ${p.owner}, ${p.days}d`).concat(r.points.length > 15 ? [`  …and ${r.points.length - 15} more (see the Excel file)`] : []), "None.");
  section("Next week", r.nextWeek.map((n) => `  • ${n.kind}: ${n.item}${n.who ? ` – ${n.who}` : ""}${n.due ? ` (${d(n.due)})` : ""}`), "Nothing scheduled yet.");
  out.push("Full step-by-step status is in the attached Excel file.");
  return out.join("\n");
}

/** The same email as HTML tables, so it pastes cleanly into Outlook or Gmail. */
export function weeklyReportHtml(r: WeeklyReport): string {
  const td = 'style="border:1px solid #d0d5dd;padding:4px 8px;vertical-align:top;font-size:13px"';
  const th = 'style="border:1px solid #d0d5dd;padding:4px 8px;background:#f2f4f7;text-align:left;font-size:13px"';
  const table = (head: string[], rows: (string | number)[][], empty: string) =>
    rows.length
      ? `<table style="border-collapse:collapse;margin:4px 0 14px">${`<tr>${head.map((h) => `<th ${th}>${esc(h)}</th>`).join("")}</tr>`}${rows.map((row) => `<tr>${row.map((c) => `<td ${td}>${esc(String(c))}</td>`).join("")}</tr>`).join("")}</table>`
      : `<p style="margin:4px 0 14px;color:#667085">${esc(empty)}</p>`;
  const h3 = (t: string) => `<h3 style="margin:12px 0 4px;font-size:14px">${esc(t)}</h3>`;
  return [
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#101828">`,
    `<p><b>${esc(r.engagement)}: weekly update, ${d(r.from)} – ${d(r.to)}</b></p>`,
    `<ul>${summaryLines(r).map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`,
    h3("Done this week"),
    table(["Date", "Workpaper", "Steps", "Update", "By"], r.movement.map((m) => [d(m.date), m.workpaper, m.steps, m.what, m.by]), "No status changes this week."),
    h3("Progress by person"),
    table(["Person", "Steps", "Closed", "In review", "In progress", "Not started", "Points to clear"], r.people.map((p) => [p.person, p.steps, p.closed, p.inReview, p.withThem, p.notStarted, p.pointsOwed]), "No steps assigned."),
    h3("Waiting on the client"),
    table(["Step", "Owner", "Waiting for", "Days"], r.blocked.map((b) => [`${b.number} ${b.step}`.trim(), b.owner, b.waitingFor, b.days]), "Nothing blocked."),
    h3("Open review points"),
    table(["Workpaper", "Point", "Owner", "Days open"], r.points.slice(0, 15).map((p) => [p.workpaper, p.point, p.owner, p.days]), "None."),
    r.points.length > 15 ? `<p style="color:#667085">…and ${r.points.length - 15} more in the Excel file.</p>` : "",
    h3("Next week"),
    table(["What", "Item", "Who", "Due"], r.nextWeek.map((n) => [n.kind, n.item, n.who, n.due ? d(n.due) : ""]), "Nothing scheduled yet."),
    `<p style="color:#667085">Full step-by-step status is in the attached Excel file.</p></div>`,
  ].join("");
}

/** Sheets for the Excel file: summary, this week, status, points, blocked, people, next week. */
export function weeklyReportSheets(r: WeeklyReport): { name: string; head: string[]; rows: (string | number)[][] }[] {
  const h = r.headline;
  return [
    {
      name: "Summary",
      head: ["", ""],
      rows: [
        ["Engagement", r.engagement],
        ["Week", `${r.from} to ${r.to}`],
        ["Prepared on", r.today],
        ["Worksteps (applicable)", h.applicable],
        ["Closed", h.closed],
        ["% closed", `${h.pct}%`],
        ["With the reviewer", h.inReview],
        ["With the preparer", h.withPreparer],
        ["Not started", h.notStarted],
        ["Updates this week", h.movedThisWeek],
        ["Reviews cleared this week", h.closedThisWeek],
        ["Open review points", h.openPoints],
        ["Steps waiting on the client", h.blocked],
      ],
    },
    { name: "This week", head: ["Date", "Workpaper", "Steps", "Update", "By"], rows: r.movement.map((m) => [m.date, m.workpaper, m.steps, m.what, m.by]) },
    {
      name: "Status",
      head: ["Area", "No.", "Workstep", "Owner", "Step status", "Workpaper", "Preparer", "Workpaper status", "Review cleared", "Open points"],
      rows: r.status.map((s) => [s.area, s.number, s.step, s.owner, s.status, s.workpaper, s.preparer, s.wpStatus, s.reviewCleared, s.openPoints]),
    },
    { name: "Review points", head: ["Workpaper", "Step", "Point", "Owner", "Raised", "Due", "Status", "Days open"], rows: r.points.map((p) => [p.workpaper, p.step, p.point, p.owner, p.raised, p.due, p.status, p.days]) },
    { name: "Blocked", head: ["Area", "No.", "Workstep", "Owner", "Waiting for", "At the client", "Days waiting"], rows: r.blocked.map((b) => [b.area, b.number, b.step, b.owner, b.waitingFor, b.atClient, b.days]) },
    { name: "People", head: ["Person", "Steps", "Closed", "In review", "In progress", "Not started", "Points to clear"], rows: r.people.map((p) => [p.person, p.steps, p.closed, p.inReview, p.withThem, p.notStarted, p.pointsOwed]) },
    { name: "Next week", head: ["What", "Item", "Who", "Due"], rows: r.nextWeek.map((n) => [n.kind, n.item, n.who, n.due]) },
  ];
}
