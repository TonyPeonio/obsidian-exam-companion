import { describe, expect, it, vi } from "vitest";
import { addDays, today } from "../src/core/dates";
import { createPlan } from "../src/core/exam";
import ExamCompanionPlugin from "../src/main";
import { DEFAULT_SETTINGS } from "../src/settings";
import { FakeVault, lectureVault } from "./fakes";

/**
 * The commands themselves, run against an in-memory vault with a stand-in for the Obsidian
 * app. The dialog is replaced by its answer; everything else is the plugin's own code.
 */

const dialog = vi.hoisted(() => ({ answer: null as unknown }));
vi.mock("../src/plan-modal", () => ({
	PlanModal: class {
		result = Promise.resolve(dialog.answer);
		open(): void {}
	},
}));

interface Harness {
	planExam(): Promise<void>;
	recordResults(file: unknown): Promise<void>;
	settings: typeof DEFAULT_SETTINGS;
	app: unknown;
	vault: FakeVault;
	saveData(data: unknown): Promise<void>;
}

function pluginOn(vault: FakeVault, app: Record<string, unknown> = {}): { plugin: Harness; opened: string[] } {
	const plugin = new (ExamCompanionPlugin as unknown as new () => Harness)();
	const opened: string[] = [];
	plugin.app = { workspace: { openLinkText: async (path: string) => void opened.push(path) }, ...app };
	plugin.vault = vault;
	plugin.settings = { ...DEFAULT_SETTINGS };
	plugin.saveData = async () => {};
	return { plugin, opened };
}

const start = today();
const req = { courseFolder: "Courses/CSCI 470", exam: "Midterm 2", examDate: addDays(start, 14), startDate: start, minutesPerDay: 45 };

describe("Plan an exam (command)", () => {
	it("planning the same exam a second time leaves the first plan note as the student left it", async () => {
		const vault = lectureVault();
		const { plugin, opened } = pluginOn(vault);
		const path = `${plugin.settings.examsFolder}/CSCI 470 – Midterm 2 ${req.examDate}.md`;
		dialog.answer = req;
		await plugin.planExam();
		expect(vault.exists(path)).toBe(true);
		// A week of work in the note.
		const worked = (await vault.read(path)).replace("- [ ] ", "- [x] ") + "\n## My notes\n\nAsk about boosting in office hours.\n";
		await vault.modify(path, worked);
		dialog.answer = { ...req, minutesPerDay: 90 };
		await plugin.planExam();
		expect(await vault.read(path)).toBe(worked);
		const second = path.replace(/\.md$/, " 2.md");
		expect(await vault.read(second)).toContain("minutes_per_day: 90");
		expect(opened).toEqual([path, second]);
	});
});

describe("Record quiz results (command)", () => {
	it("ends without an unhandled error and without writing when the plan cannot be rebuilt", async () => {
		const { content } = await createPlan(lectureVault(), req);
		// ## Topics was deleted; a quiz with one wrong answer is in the note.
		const note = content.slice(0, content.indexOf("## Topics")) + `## Quiz ${start}\n\n- [ ] What is an isolation forest?\n    > [!answer]- Answer\n    > A tree ensemble.\n`;
		const writes: string[] = [];
		const { plugin } = pluginOn(lectureVault(), { vault: { read: async () => note, modify: async (_file: unknown, text: string) => void writes.push(text) } });
		await expect(plugin.recordResults({})).resolves.toBeUndefined();
		expect(writes).toEqual([]);
	});

	it("writes the weak topic and the rebuilt days in one write, and nothing else in the note changes", async () => {
		const { content, plan } = await createPlan(lectureVault(), req);
		const first = plan.days[0].items[0];
		const note = `${content}\n## My notes\n\nline one\n\n\nline two\n\n## Quiz ${start}\n\n- [ ] A question I got wrong?\n    > [!answer]- Answer\n    > The answer.\n    > Source: ${first.link}\n`;
		const writes: string[] = [];
		const { plugin } = pluginOn(lectureVault(), { vault: { read: async () => note, modify: async (_file: unknown, text: string) => void writes.push(text) } });
		await plugin.recordResults({});
		expect(writes).toHaveLength(1);
		expect(writes[0]).toContain(`weak_topics:\n  - ${first.title}\n---\n`);
		const afterPlan = (s: string) => s.slice(s.indexOf("## Topics"));
		expect(afterPlan(writes[0])).toBe(afterPlan(note));
	});
});
