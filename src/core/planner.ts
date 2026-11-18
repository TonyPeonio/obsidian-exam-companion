import { addDays, daysBetween, dateRange, weekday } from "./dates";
import { parseFrontmatter, renderFrontmatter, setFrontmatterList, type FrontmatterValue } from "./frontmatter";
import { topicLink, type Topic } from "./topics";

/**
 * The study plan: deterministic scheduling of topics over the days before an exam, the plan
 * note's markdown, and parsing it back so the plan can be rebuilt from today onward.
 */

export type ItemKind = "learn" | "review" | "final";

export interface PlanItem {
	topicId: string;
	title: string;
	minutes: number;
	kind: ItemKind;
	/** `[[Note#Heading]]` */
	link: string;
	done: boolean;
}

export interface PlanDay {
	date: string;
	items: PlanItem[];
}

export interface PlanMeta {
	exam: string;
	course: string;
	courseFolder: string;
	/** Exam date, YYYY-MM-DD. */
	date: string;
	startDate: string;
	minutesPerDay: number;
	weakTopics: string[];
}

export interface Plan {
	meta: PlanMeta;
	days: PlanDay[];
	topics: Topic[];
}

export const MIN_SLOT = 10;
export const REVIEW_GAP = [3, 4, 5];
export const FINAL_DAYS = 2;

export class PlanError extends Error {}

interface Budget {
	date: string;
	left: number;
	items: PlanItem[];
}

function minutesFor(topic: Topic, totalWords: number, budget: number, cap: number): number {
	const share = totalWords > 0 ? topic.words / totalWords : 1;
	return Math.max(MIN_SLOT, Math.min(cap, Math.round(share * budget)));
}

/**
 * Puts `item` on the first day from `fromIndex` with room; when the range is full, on the
 * first later day with room; when every day is full, on the least loaded one in range.
 */
function place(days: Budget[], fromIndex: number, toIndex: number, item: PlanItem): void {
	const lo = Math.max(0, Math.min(fromIndex, days.length - 1));
	const hi = Math.max(lo, Math.min(toIndex, days.length - 1));
	for (let i = lo; i < days.length; i++) {
		if (days[i].left >= item.minutes) {
			days[i].items.push(item);
			days[i].left -= item.minutes;
			return;
		}
	}
	let best = lo;
	for (let i = lo; i <= hi; i++) if (days[i].left > days[best].left) best = i;
	days[best].items.push(item);
	days[best].left -= item.minutes;
}

export interface ScheduleOptions {
	/** Topics already covered in a first pass (their learn slot is in the past). */
	learned?: Set<string>;
	/** Topics whose review already happened. */
	reviewed?: Set<string>;
	weakTopics?: string[];
	/**
	 * Items the student has already ticked on a day of this schedule, by date. They stay on
	 * their day as they are, use that day's minutes, and are not scheduled a second time.
	 */
	done?: Map<string, PlanItem[]>;
}

/**
 * Schedules `topics` over the days from `start` to the day before `examDate`. Every topic
 * gets a first pass and a review 3–5 days later; the last two days are mixed review of the
 * weakest and heaviest topics. Deterministic.
 */
export function buildSchedule(topics: Topic[], start: string, examDate: string, minutesPerDay: number, opts: ScheduleOptions = {}): PlanDay[] {
	const dates = dateRange(start, addDays(examDate, -1));
	if (dates.length === 0) throw new PlanError("The exam date must be after the start date.");
	if (topics.length === 0) throw new PlanError("No topics found: the course folder has no notes with content.");
	const cap = Math.max(MIN_SLOT, minutesPerDay);
	const days: Budget[] = dates.map((date) => {
		const items = (opts.done?.get(date) ?? []).slice();
		return { date, left: cap - items.reduce((n, i) => n + i.minutes, 0), items };
	});
	const finalCount = dates.length >= 4 ? FINAL_DAYS : dates.length >= 2 ? 1 : 0;
	const studyDays = days.slice(0, days.length - finalCount);
	const finalDays = days.slice(days.length - finalCount);
	const learned = new Set(opts.learned ?? []);
	const reviewed = new Set(opts.reviewed ?? []);
	const weak = new Set(opts.weakTopics ?? []);
	const learnedOn = new Map<string, number>();
	// What is already ticked counts as done; a ticked first pass still gets its review 3–5 days later.
	(studyDays.length ? studyDays : days).forEach((d, index) => {
		for (const i of d.items) if (i.kind === "learn") learnedOn.set(i.topicId, index);
	});
	for (const d of days) {
		for (const i of d.items) {
			if (i.kind === "learn") learned.add(i.topicId);
			else if (i.kind === "review") reviewed.add(i.topicId);
		}
	}

	const toLearn = topics.filter((t) => !learned.has(t.id));
	const totalWords = toLearn.reduce((n, t) => n + t.words, 0);
	// Review slots are shares of all topics, so a rebuild with nothing left to learn does not
	// turn every review into half a day.
	const allWords = topics.reduce((n, t) => n + t.words, 0);
	// Half the study time goes to first passes, the rest to reviews and slack.
	const learnBudget = Math.max(studyDays.length, 1) * cap * 0.5;
	let cursor = 0;
	for (const t of toLearn) {
		const minutes = minutesFor(t, totalWords, learnBudget, cap);
		const item: PlanItem = { topicId: t.id, title: t.title, minutes, kind: "learn", link: topicLink(t), done: false };
		const target = studyDays.length ? studyDays : days;
		// Fill days in order; a topic that does not fit moves to the next day. When the runway is
		// too short for everything, the overflow goes to the least loaded day instead of piling
		// onto the last one.
		while (cursor < target.length - 1 && target[cursor].left < minutes && target[cursor].items.length > 0) cursor++;
		let at = cursor;
		if (target[at].left < minutes && target[at].items.length > 0) {
			for (let i = 0; i < target.length; i++) if (target[i].left > target[at].left) at = i;
		}
		target[at].items.push(item);
		target[at].left -= minutes;
		learnedOn.set(t.id, at);
	}
	// Reviews: 3–5 days after the first pass; topics learned before this plan get one early.
	for (const t of topics) {
		if (reviewed.has(t.id)) continue;
		const base = learnedOn.get(t.id);
		const minutes = Math.max(MIN_SLOT, Math.round(minutesFor(t, allWords, learnBudget, cap) / 2));
		const item: PlanItem = { topicId: t.id, title: t.title, minutes, kind: "review", link: topicLink(t), done: false };
		const target = studyDays.length ? studyDays : days;
		if (base === undefined) place(target, 0, Math.min(2, target.length - 1), item);
		else if (base + REVIEW_GAP[0] <= target.length - 1) place(target, base + REVIEW_GAP[0], base + REVIEW_GAP[2], item);
		else if (finalDays.length) place(finalDays, 0, finalDays.length - 1, item);
		else place(target, Math.min(base + 1, target.length - 1), target.length - 1, item);
	}
	// Weak topics get one more review as soon as there is room.
	for (const t of topics) {
		if (!weak.has(t.id) && !weak.has(t.title)) continue;
		const minutes = Math.max(MIN_SLOT, Math.round(minutesFor(t, allWords, learnBudget, cap) / 2));
		const item: PlanItem = { topicId: t.id, title: `${t.title}`, minutes, kind: "review", link: topicLink(t), done: false };
		const target = studyDays.length ? studyDays : days;
		place(target, 0, target.length - 1, item);
	}
	// Final days: mixed review, weakest then heaviest first.
	if (finalDays.length) {
		const ranked = topics.slice().sort((a, b) => {
			const wa = weak.has(a.id) || weak.has(a.title) ? 1 : 0;
			const wb = weak.has(b.id) || weak.has(b.title) ? 1 : 0;
			return wb - wa || b.words - a.words || a.title.localeCompare(b.title);
		});
		const perDay = Math.max(1, Math.min(ranked.length, Math.floor(cap / MIN_SLOT)));
		for (let d = 0; d < finalDays.length; d++) {
			const picks: Topic[] = [];
			for (let k = 0; k < perDay; k++) picks.push(ranked[(d * perDay + k) % ranked.length]);
			const unique = picks.filter((t, i) => picks.findIndex((x) => x.id === t.id) === i);
			const minutes = Math.max(MIN_SLOT, Math.floor(cap / unique.length));
			for (const t of unique) {
				if (finalDays[d].items.some((i) => i.kind === "final" && i.topicId === t.id)) continue;
				finalDays[d].items.push({ topicId: t.id, title: t.title, minutes, kind: "final", link: topicLink(t), done: false });
			}
		}
	}
	return days.map((d) => ({ date: d.date, items: d.items }));
}

const KIND_PREFIX: Record<ItemKind, string> = { learn: "", review: "Review: ", final: "Final review: " };

export function renderItem(item: PlanItem): string {
	return `- [${item.done ? "x" : " "}] ${KIND_PREFIX[item.kind]}${item.title} — ${item.minutes} min — ${item.link}`;
}

/** What a rebuild carries over from the note as written: day headings and the student's own lines, by date. */
export interface KeptText {
	headings?: Map<string, string>;
	extra?: Map<string, string[]>;
}

/** A line that starts a list item or is indented: it may follow a task line directly. */
const LIST_OR_INDENTED = /^(?:\s|[-*+] |\d+[.)] )/;

export function renderDays(days: PlanDay[], keep: KeptText = {}): string {
	const out: string[] = [];
	for (const day of days) {
		let extra = keep.extra?.get(day.date) ?? [];
		// With no task above them the kept lines start right under the heading's blank line.
		if (day.items.length === 0) while (extra.length && extra[0] === "") extra = extra.slice(1);
		out.push(keep.headings?.get(day.date) ?? `### ${day.date} (${weekday(day.date)})`, "");
		if (day.items.length === 0 && extra.length === 0) out.push("- Rest day", "");
		else {
			for (const item of day.items) out.push(renderItem(item));
			// Markdown reads a text line directly under a list item as part of that item, so a
			// remark gets a blank line between it and the last task. Own list items follow directly.
			if (day.items.length && extra.length && extra[0] !== "" && !LIST_OR_INDENTED.test(extra[0])) out.push("");
			out.push(...extra, "");
		}
	}
	return out.join("\n").trimEnd() + "\n";
}

export function renderPlanNote(plan: Plan): string {
	const fm: Record<string, FrontmatterValue> = {
		exam: plan.meta.exam,
		course: plan.meta.course,
		course_folder: plan.meta.courseFolder,
		date: plan.meta.date,
		start_date: plan.meta.startDate,
		minutes_per_day: String(plan.meta.minutesPerDay),
		weak_topics: plan.meta.weakTopics,
	};
	const total = plan.days.reduce((n, d) => n + d.items.reduce((m, i) => m + i.minutes, 0), 0);
	const lines = [
		renderFrontmatter(fm).trimEnd(),
		`# ${plan.meta.course} – ${plan.meta.exam}`,
		"",
		`Exam on ${plan.meta.date} (${weekday(plan.meta.date)}). ${plan.topics.length} topics over ${plan.days.length} days, about ${Math.round(total / Math.max(1, plan.days.length))} minutes a day. Tick items as you go; run *Today's quiz* for questions on today's topics and *Record quiz results* to add weak topics to the plan.`,
		"",
		"## Plan",
		"",
		renderDays(plan.days).trimEnd(),
		"",
		"## Topics",
		"",
		...plan.topics.map((t) => `- ${t.title} (${t.words} words) — ${topicLink(t)}`),
		"",
	];
	return lines.join("\n");
}

const ITEM_RE = /^- \[( |x|X)\] (Final review: |Review: )?(.+?) — (\d+) min — (\[\[[^\]]+\]\])\s*$/;
const TOPIC_RE = /^- (.+?) \((\d+) words\) — (\[\[[^\]]+\]\])\s*$/;

/** The topic id a link denotes: the path with `.md` plus `#heading`. */
export function topicIdFromLink(link: string): string {
	const inner = link.replace(/^\[\[|\]\]$/g, "");
	const { note, heading } = splitTopicId(inner);
	const withExt = /\.md$/i.test(note) ? note : `${note}.md`;
	return heading ? `${withExt}#${heading}` : withExt;
}

/** Splits at the first `#` only, so a heading such as `C# basics` survives. */
export function splitTopicId(id: string): { note: string; heading?: string } {
	const idx = id.indexOf("#");
	if (idx < 0) return { note: id };
	return { note: id.slice(0, idx), heading: id.slice(idx + 1) || undefined };
}

/** Splits a body into `## ` sections, keeping text before the first heading under "". */
export function splitSections(body: string): { heading: string; text: string }[] {
	const out: { heading: string; text: string }[] = [];
	let heading = "";
	let lines: string[] = [];
	let inFence = false;
	for (const line of body.split("\n")) {
		if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
		const m = !inFence && /^## (.+?)\s*$/.exec(line);
		if (m) {
			out.push({ heading, text: lines.join("\n") });
			heading = m[1];
			lines = [];
			continue;
		}
		lines.push(line);
	}
	out.push({ heading, text: lines.join("\n") });
	return out;
}

export function parsePlanNote(content: string): Plan {
	const fm = parseFrontmatter(content);
	const str = (k: string) => {
		const v = fm.data[k];
		return typeof v === "string" ? v : "";
	};
	const list = (k: string) => {
		const v = fm.data[k];
		return Array.isArray(v) ? v : [];
	};
	if (!str("date") || !str("exam")) throw new PlanError("This note is not an Exam Companion plan (no exam/date in its frontmatter).");
	const secs = splitSections(fm.body);
	const planSec = secs.find((s) => s.heading === "Plan");
	const topicsSec = secs.find((s) => s.heading === "Topics");
	const days: PlanDay[] = [];
	let day: PlanDay | null = null;
	for (const line of (planSec?.text ?? "").split("\n")) {
		const d = /^### (\d{4}-\d{2}-\d{2})/.exec(line);
		if (d) {
			day = { date: d[1], items: [] };
			days.push(day);
			continue;
		}
		const it = ITEM_RE.exec(line);
		if (it && day) {
			const kind: ItemKind = it[2] === "Final review: " ? "final" : it[2] === "Review: " ? "review" : "learn";
			day.items.push({ done: it[1] !== " ", kind, title: it[3], minutes: Number(it[4]), link: it[5], topicId: topicIdFromLink(it[5]) });
		}
	}
	const topics: Topic[] = [];
	for (const line of (topicsSec?.text ?? "").split("\n")) {
		const m = TOPIC_RE.exec(line);
		if (!m) continue;
		const id = topicIdFromLink(m[3]);
		const { note, heading } = splitTopicId(id);
		topics.push({ id, title: m[1], note, heading, text: "", words: Number(m[2]) });
	}
	return {
		meta: {
			exam: str("exam"),
			course: str("course"),
			courseFolder: str("course_folder"),
			date: str("date"),
			startDate: str("start_date") || days[0]?.date || str("date"),
			minutesPerDay: Number(str("minutes_per_day")) || 45,
			weakTopics: list("weak_topics"),
		},
		days,
		topics,
	};
}

const DAY_RE = /^### (\d{4}-\d{2}-\d{2})/;

/**
 * Rebuilds the plan from `todayDate` onward and changes nothing else in the note. Only the
 * lines of `## Plan` from the first day dated today or later are written again: the
 * frontmatter, the days before today and every other section stay byte for byte as they are.
 * What was learned or reviewed before today is not scheduled again; weak topics get an extra
 * review. In the days that are rebuilt, the student's own text survives: ticked items stay
 * ticked on their day and are not planned a second time, and lines that are not plan items
 * (own tasks, remarks) stay under their day.
 */
export function rebuildPlan(content: string, todayDate: string): string {
	const plan = parsePlanNote(content);
	if (daysBetween(todayDate, plan.meta.date) <= 0) return content;
	if (plan.topics.length === 0) throw new PlanError("This plan has no topic lines under ## Topics, so its remaining days cannot be rebuilt.");
	const start = plan.days.length && plan.days[0].date > todayDate ? plan.days[0].date : todayDate;

	// The lines of the `## Plan` section, found the way splitSections finds it.
	const lines = content.split("\n");
	const fmBlock = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content)?.[0] ?? "";
	let planStart = -1;
	let planEnd = lines.length;
	let inFence = false;
	for (let i = fmBlock ? (fmBlock.endsWith("\n") ? fmBlock.split("\n").length - 1 : lines.length) : 0; i < lines.length; i++) {
		if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
		const m = !inFence && /^## (.+?)\s*$/.exec(lines[i]);
		if (!m) continue;
		if (planStart >= 0) {
			planEnd = i;
			break;
		}
		if (m[1] === "Plan") planStart = i;
	}
	if (planStart < 0) return content;
	let from = planEnd;
	for (let i = planStart + 1; i < planEnd; i++) {
		const d = DAY_RE.exec(lines[i]);
		if (d && d[1] >= start) {
			from = i;
			break;
		}
	}

	// The days the new schedule has, and the topics it can place.
	const scheduledDates = new Set(dateRange(start, addDays(plan.meta.date, -1)));
	const topicIds = new Set(plan.topics.map((t) => t.id));

	// What the student wrote in the part that is rebuilt.
	const headings = new Map<string, string>();
	const extra = new Map<string, string[]>();
	let date = "";
	// Blank lines since the last non-blank line of the day; those right under the heading do not count.
	let blanks = 0;
	let inDay = false;
	for (let i = from; i < planEnd; i++) {
		const line = lines[i].replace(/\r$/, "");
		const d = DAY_RE.exec(line);
		if (d) {
			date = d[1];
			if (!headings.has(date)) headings.set(date, line);
			blanks = 0;
			inDay = false;
			continue;
		}
		if (!line.trim()) {
			if (inDay) blanks++;
			continue;
		}
		inDay = true;
		const item = ITEM_RE.exec(line);
		// An unticked plan item is scheduled again, but only when its topic is one the schedule
		// knows: a line of the same shape that links to any other note is the student's own task
		// and would be gone otherwise.
		const scheduledAgain = !!item && item[1] === " " && date >= start && topicIds.has(topicIdFromLink(item[5]));
		// A ticked item on a day of the schedule is kept through `done` below; on any other day
		// it is kept as the line it is.
		const keptAsDone = !!item && item[1] !== " " && scheduledDates.has(date);
		if (scheduledAgain || keptAsDone || line.trim() === "- Rest day") {
			blanks = 0;
			continue;
		}
		// Blank lines between the student's lines (paragraphs, a code block) stay where they are.
		const kept = extra.get(date) ?? [];
		for (; blanks > 0; blanks--) kept.push("");
		kept.push(line);
		extra.set(date, kept);
	}

	const learned = new Set<string>();
	const reviewed = new Set<string>();
	const done = new Map<string, PlanItem[]>();
	for (const d of plan.days) {
		for (const i of d.items) {
			if (d.date < start) {
				if (i.kind === "learn") learned.add(i.topicId);
				else reviewed.add(i.topicId);
			} else if (i.done && scheduledDates.has(d.date)) done.set(d.date, [...(done.get(d.date) ?? []), i]);
		}
	}
	const future = buildSchedule(plan.topics, start, plan.meta.date, plan.meta.minutesPerDay, { learned, reviewed, weakTopics: plan.meta.weakTopics, done });
	// Days the schedule no longer has (the exam was moved earlier) keep the student's lines.
	const scheduled = new Set(future.map((d) => d.date));
	const leftover = Array.from(extra.keys())
		.filter((d) => !scheduled.has(d))
		.map((d) => ({ date: d, items: [] }));
	const rendered = renderDays([...future, ...leftover], { headings, extra }).trimEnd().split("\n");

	const head = lines.slice(0, from);
	while (head.length > planStart + 1 && head[head.length - 1].trim() === "") head.pop();
	const tail = lines.slice(planEnd);
	return [...head, "", ...rendered, "", ...tail].join("\n");
}

/**
 * Adds titles to the plan's weak topics and returns the updated content. Only the
 * `weak_topics` lines of the frontmatter are written; the note is returned as it is when
 * there is nothing to add.
 */
export function addWeakTopics(content: string, titles: string[]): string {
	const value = parseFrontmatter(content).data.weak_topics;
	const existing = Array.isArray(value) ? value : value ? [value] : [];
	// Compared by title, not by count: a list that holds one topic twice still takes a new one.
	const add = Array.from(new Set(titles.map((t) => t.trim()).filter(Boolean))).filter((t) => !existing.includes(t));
	if (add.length === 0) return content;
	return setFrontmatterList(content, "weak_topics", [...existing, ...add]);
}

/** The items planned for `date`, with the topics they refer to. */
export function itemsOn(plan: Plan, date: string): PlanItem[] {
	return plan.days.find((d) => d.date === date)?.items ?? [];
}

/** The plan note name for a course and exam. */
export function planNoteName(course: string, exam: string, examDate: string): string {
	const safe = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim();
	return `${safe(course)} – ${safe(exam)} ${examDate}.md`;
}
