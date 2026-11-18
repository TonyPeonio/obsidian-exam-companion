import { describe, expect, it } from "vitest";
import { createPlan } from "../src/core/exam";
import { addWeakTopics, itemsOn, parsePlanNote, rebuildPlan, renderItem } from "../src/core/planner";
import { buildQuizUserMessage, flashcards, latestQuiz, quizTopicsFor, renderQuizSection } from "../src/core/quiz";
import { createNote } from "../src/core/vault";
import { lectureVault } from "./fakes";

/** What the plugin must never do: lose or rewrite text the student put into a note. */

const req = { courseFolder: "Courses/CSCI 470", exam: "Midterm 2", examDate: "2026-11-22", startDate: "2026-11-08", minutesPerDay: 45 };
const quiz = renderQuizSection("2026-11-08", [
	{ question: "What is an isolation forest?", answer: "A tree ensemble.\nShort paths mean anomalies.", link: "[[Courses/CSCI 470/2026-09-11#2026-09-11]]", title: "Isolation forests (2026-09-11)" },
]);

describe("Plan an exam", () => {
	it("does not overwrite a plan note that already exists; the new plan gets a free name", async () => {
		const vault = lectureVault();
		const first = await createPlan(vault, req);
		const path = `Exams/${first.fileName}`;
		expect(await createNote(vault, path, first.content)).toBe(path);
		// A week of work in the note: a tick and a quiz with its results.
		const worked = first.content.replace("- [ ] ", "- [x] ") + "\n" + quiz.replace("- [ ] ", "- [x] ");
		await vault.modify(path, worked);
		// Planning the same exam again (say, with more minutes per day) asks for the same file name.
		const second = await createPlan(vault, { ...req, minutesPerDay: 90 });
		expect(second.fileName).toBe(first.fileName);
		const written = await createNote(vault, `Exams/${second.fileName}`, second.content);
		expect(written).toBe("Exams/CSCI 470 – Midterm 2 2026-11-22 2.md");
		expect(await vault.read(path)).toBe(worked);
		expect(await vault.read(written)).toBe(second.content);
		expect(await createNote(vault, path, second.content)).toBe("Exams/CSCI 470 – Midterm 2 2026-11-22 3.md");
		expect(await vault.read(path)).toBe(worked);
	});
});

describe("Record quiz results", () => {
	it("keeps the student's own lines, today's ticks, other properties and spacing", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const todayDate = "2026-11-10";
		const todayItem = itemsOn(parsePlanNote(content), todayDate)[0];
		expect(todayItem).toBeDefined();
		const edited =
			content
				// Properties added in Obsidian or by hand that the plugin does not know.
				.replace("weak_topics: []\n---\n", "weak_topics: []\nreviewed: true\nprofessor name: Dr. Ada\nrooms:\n  north: 101\n---\n")
				// An own task under a day that has passed.
				.replace("### 2026-11-08 (Sun)\n\n", "### 2026-11-08 (Sun)\n\n- [x] Problem set 3, questions 1 to 4\n")
				// Today: a note, and the first item ticked before the quiz was recorded.
				.replace("### 2026-11-10 (Tue)\n\n", "### 2026-11-10 (Tue)\n\nOffice hours at 15:00, ask about boosting.\n")
				.replace(renderItem(todayItem), renderItem({ ...todayItem, done: true })) + "\n## My notes\n\nline one\n\n\n\nline two, three blank lines above\n";
		expect(itemsOn(parsePlanNote(edited), todayDate)[0].done).toBe(true);

		const rebuilt = rebuildPlan(addWeakTopics(edited, ["Gradient boosting (2026-09-18)"]), todayDate);
		const after = parsePlanNote(rebuilt);
		expect(after.meta.weakTopics).toEqual(["Gradient boosting (2026-09-18)"]);
		// Frontmatter: only weak_topics changed.
		expect(rebuilt).toContain("reviewed: true\nprofessor name: Dr. Ada\nrooms:\n  north: 101\n---\n");
		// Everything before today is byte for byte what it was.
		const untilToday = (s: string) => s.slice(s.indexOf("## Plan"), s.indexOf("### 2026-11-10"));
		expect(untilToday(rebuilt)).toBe(untilToday(edited));
		expect(rebuilt).toContain("### 2026-11-08 (Sun)\n\n- [x] Problem set 3, questions 1 to 4\n");
		// Today's note stays under today.
		const at = rebuilt.indexOf("Office hours at 15:00, ask about boosting.");
		expect(at).toBeGreaterThan(rebuilt.indexOf("### 2026-11-10 (Tue)"));
		expect(at).toBeLessThan(rebuilt.indexOf("### 2026-11-11"));
		// Today's tick stays, and the ticked item is not planned a second time.
		expect(itemsOn(after, todayDate).some((i) => i.topicId === todayItem.topicId && i.kind === todayItem.kind && i.done)).toBe(true);
		expect(after.days.flatMap((d) => d.items).filter((i) => i.topicId === todayItem.topicId && i.kind === todayItem.kind)).toHaveLength(1);
		// Text outside the plan keeps its blank lines.
		expect(rebuilt).toContain("## My notes\n\nline one\n\n\n\nline two, three blank lines above\n");
		// The weak topic still gets its extra review, and a second run changes nothing.
		expect(after.days.filter((d) => d.date >= todayDate).flatMap((d) => d.items).filter((i) => i.title === "Gradient boosting (2026-09-18)" && i.kind === "review").length).toBeGreaterThanOrEqual(2);
		expect(rebuildPlan(rebuilt, todayDate)).toBe(rebuilt);
		expect(addWeakTopics(rebuilt, ["Gradient boosting (2026-09-18)"])).toBe(rebuilt);
	});

	it("keeps own lines and ticks in the days it rebuilds, with the plan as last section and after the exam moved", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const todayDate = "2026-11-10";
		const head = content.slice(0, content.indexOf("## Plan"));
		const planSection = content.slice(content.indexOf("## Plan"), content.indexOf("## Topics"));
		const topicsSection = content.slice(content.indexOf("## Topics"));
		// `## Plan` moved to the end of the note, an own task on a later day, a final review done early.
		const reordered = (head + topicsSection + "\n" + planSection.trimEnd() + "\n")
			.replace("### 2026-11-15 (Sun)\n\n", "### 2026-11-15 (Sun)\n\n- [ ] Own task: past paper 2024\n")
			.replace("- [ ] Final review: ", "- [x] Final review: ");
		const tickedFinal = parsePlanNote(reordered).days.flatMap((d) => d.items.map((i) => ({ ...i, date: d.date }))).find((i) => i.done)!;
		expect(tickedFinal.kind).toBe("final");
		const rebuilt = rebuildPlan(reordered, todayDate);
		const own = rebuilt.indexOf("- [ ] Own task: past paper 2024");
		expect(own).toBeGreaterThan(rebuilt.indexOf("### 2026-11-15 (Sun)"));
		expect(own).toBeLessThan(rebuilt.indexOf("### 2026-11-16"));
		const sameFinal = itemsOn(parsePlanNote(rebuilt), tickedFinal.date).filter((i) => i.kind === "final" && i.topicId === tickedFinal.topicId);
		expect(sameFinal).toHaveLength(1);
		expect(sameFinal[0].done).toBe(true);
		expect(rebuilt.startsWith(head + topicsSection)).toBe(true);
		expect(rebuilt.endsWith("]]\n")).toBe(true);
		expect(rebuildPlan(rebuilt, todayDate)).toBe(rebuilt);

		// The exam was moved four days earlier by editing the date property; a remark sits on a day that no longer exists.
		const moved = content.replace("date: 2026-11-22\n", "date: 2026-11-18\n").replace("### 2026-11-20 (Fri)\n\n", "### 2026-11-20 (Fri)\n\nBring the calculator.\n");
		const shorter = rebuildPlan(moved, todayDate);
		expect(parsePlanNote(shorter).days.filter((d) => d.items.length > 0).every((d) => d.date < "2026-11-18")).toBe(true);
		expect(shorter).toContain("### 2026-11-20 (Fri)\n\nBring the calculator.\n");
		expect(shorter).not.toContain("### 2026-11-19");
		expect(rebuildPlan(shorter, todayDate)).toBe(shorter);
	});

	it("says what is missing when the plan has no topic list, instead of blaming the course folder", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const noTopics = content.slice(0, content.indexOf("## Topics"));
		expect(() => rebuildPlan(noTopics, "2026-11-10")).toThrow(/## Topics/);
	});

	it("reads a plan note saved with Windows line endings", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const lf = content + "\n" + quiz;
		const crlf = lf.replace(/\n/g, "\r\n");
		expect(latestQuiz(lf)).toHaveLength(1);
		expect(latestQuiz(crlf)).toEqual(latestQuiz(lf));
		expect(flashcards(crlf)).toEqual(["What is an isolation forest?::A tree ensemble.<br>Short paths mean anomalies."]);
		expect(parsePlanNote(crlf).days).toEqual(parsePlanNote(lf).days);
		const rebuilt = rebuildPlan(crlf, "2026-11-10");
		expect(parsePlanNote(rebuilt).days).toEqual(parsePlanNote(rebuildPlan(lf, "2026-11-10")).days);
		expect(latestQuiz(rebuilt)).toEqual(latestQuiz(lf));
	});
});

describe("Today's quiz", () => {
	it("does not ask the model about topics whose notes are gone", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const items = itemsOn(parsePlanNote(content), "2026-11-08");
		expect(items.length).toBeGreaterThan(0);
		// The course folder was renamed after planning: no topic text is found any more.
		const topics = quizTopicsFor(items, []);
		expect(buildQuizUserMessage(topics, 5, 16384).message).not.toContain("(no text)");
		expect(topics).toEqual([]);
	});
});
