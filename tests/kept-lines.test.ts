import { describe, expect, it } from "vitest";
import { createPlan } from "../src/core/exam";
import { parseFrontmatter, renderFrontmatter } from "../src/core/frontmatter";
import { addWeakTopics, itemsOn, parsePlanNote, rebuildPlan, renderItem } from "../src/core/planner";
import { lectureVault } from "./fakes";

/** Lines the student wrote into the days that Record quiz results rebuilds, and the properties it writes. */

const req = { courseFolder: "Courses/CSCI 470", exam: "Midterm 2", examDate: "2026-11-22", startDate: "2026-11-08", minutesPerDay: 45 };
const todayDate = "2026-11-10";

describe("Record quiz results, the days it rebuilds", () => {
	it("keeps an own task written like a plan item when its link is not one of the plan's topics", async () => {
		const { content } = await createPlan(lectureVault(), req);
		// Same shape as the plugin's lines, but the note is not in ## Topics, so no rebuild would plan it again.
		const own = "- [ ] Past paper 2024 — 40 min — [[Exams/Past papers/2024]]";
		const edited = content.replace("### 2026-11-15 (Sun)\n\n", `### 2026-11-15 (Sun)\n\n${own}\n`);
		expect(edited).toContain(own);
		const rebuilt = rebuildPlan(edited, todayDate);
		const at = rebuilt.indexOf(own);
		expect(at).toBeGreaterThan(rebuilt.indexOf("### 2026-11-15 (Sun)"));
		expect(at).toBeLessThan(rebuilt.indexOf("### 2026-11-16"));
		expect(rebuilt.split(own)).toHaveLength(2);
		expect(rebuildPlan(rebuilt, todayDate)).toBe(rebuilt);
	});

	it("keeps the blank lines inside the student's own text and does not glue a remark to the last task", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const todayItem = itemsOn(parsePlanNote(content), todayDate)[0];
		expect(todayItem).toBeDefined();
		const own = "Formulas to memorise:\n\n```\nF = ma\n\nE = mc^2\n```\n";
		const edited = content.replace("### 2026-11-10 (Tue)\n\n", `### 2026-11-10 (Tue)\n\n${own}\n`).replace(renderItem(todayItem), renderItem({ ...todayItem, done: true }));
		expect(edited).toContain(own);
		const rebuilt = rebuildPlan(edited, todayDate);
		// The paragraph, the blank line after it and the blank line inside the code block are still there.
		expect(rebuilt).toContain(own);
		const day = rebuilt.slice(rebuilt.indexOf("### 2026-11-10 (Tue)"), rebuilt.indexOf("### 2026-11-11"));
		expect(day).toContain(renderItem({ ...todayItem, done: true }));
		// A text line directly under a list item is read by Markdown as part of that item.
		expect(day).not.toMatch(/\]\]\nFormulas to memorise/);
		expect(day).toMatch(/\]\]\n\nFormulas to memorise/);
		expect(rebuildPlan(rebuilt, todayDate)).toBe(rebuilt);
	});

	it("keeps an own task directly under the plan's tasks, without a blank line that would split the list", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const todayItem = itemsOn(parsePlanNote(content), todayDate)[0];
		const own = "- [ ] Email the TA about the review session";
		const edited = content.replace(renderItem(todayItem), `${renderItem({ ...todayItem, done: true })}\n${own}`);
		const rebuilt = rebuildPlan(edited, todayDate);
		const day = rebuilt.slice(rebuilt.indexOf("### 2026-11-10 (Tue)"), rebuilt.indexOf("### 2026-11-11"));
		expect(day).toMatch(/\]\]\n- \[ \] Email the TA about the review session\n/);
		expect(rebuildPlan(rebuilt, todayDate)).toBe(rebuilt);
	});
});

describe("Record quiz results, the weak_topics property", () => {
	it("adds a new weak topic when the list already holds one topic twice", async () => {
		const { content } = await createPlan(lectureVault(), req);
		const twice = content.replace("weak_topics: []\n", "weak_topics:\n  - Backpropagation (2026-10-02)\n  - Backpropagation (2026-10-02)\n");
		expect(parsePlanNote(twice).meta.weakTopics).toHaveLength(2);
		const added = addWeakTopics(twice, ["Gradient boosting (2026-09-18)"]);
		expect(parsePlanNote(added).meta.weakTopics).toContain("Gradient boosting (2026-09-18)");
		expect(addWeakTopics(added, ["Gradient boosting (2026-09-18)", "Backpropagation (2026-10-02)"])).toBe(added);
	});

	it("writes a title with a backslash as valid YAML and reads it back", async () => {
		const { content } = await createPlan(lectureVault(), req);
		// A heading with LaTeX: the braces make the value quoted, and inside double quotes YAML
		// reads a backslash as the start of an escape. `\m` is none, so the whole block is invalid.
		const title = "The space $\\mathbb{R}^n$";
		const out = addWeakTopics(content, [title]);
		const line = out.split("\n").find((l) => l.includes("mathbb"));
		expect(line).toBe('  - "The space $\\\\mathbb{R}^n$"');
		expect(parsePlanNote(out).meta.weakTopics).toEqual([title]);
		expect(addWeakTopics(out, [title])).toBe(out);
		// The same for an exam name, with a quote next to the backslash.
		const exam = 'Midterm: "C:\\temp"';
		const block = renderFrontmatter({ exam });
		expect(block).toBe('---\nexam: "Midterm: \\"C:\\\\temp\\""\n---\n');
		expect(parseFrontmatter(block).data.exam).toBe(exam);
		// A value written by 0.1.1, with the backslash not doubled, still reads as before.
		expect(parseFrontmatter('---\nexam: "Lab: \\alpha"\n---\n').data.exam).toBe("Lab: \\alpha");
	});
});
