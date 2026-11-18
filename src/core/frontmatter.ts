/**
 * The small YAML subset the plan note uses: `key: value` scalars and `key:` followed by
 * `- item` lines (or `key: []`). Values are kept as strings; the planner knows the types.
 */

export type FrontmatterValue = string | string[];

export interface Frontmatter {
	data: Record<string, FrontmatterValue>;
	/** Note text after the frontmatter block. */
	body: string;
	/** True when the note had a frontmatter block. */
	present: boolean;
}

export function parseFrontmatter(content: string): Frontmatter {
	const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
	if (!m) return { data: {}, body: content, present: false };
	const data: Record<string, FrontmatterValue> = {};
	let listKey: string | null = null;
	for (const raw of m[1].split(/\r?\n/)) {
		const item = /^\s*-\s*(.*)$/.exec(raw);
		if (item && listKey) {
			(data[listKey] as string[]).push(unquote(item[1]));
			continue;
		}
		const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(raw);
		if (!kv) continue;
		const [, key, value] = kv;
		if (value === "" || value === "[]") {
			data[key] = [];
			listKey = value === "" ? key : null;
		} else if (value.startsWith("[") && value.endsWith("]")) {
			data[key] = value
				.slice(1, -1)
				.split(",")
				.map((s) => unquote(s.trim()))
				.filter(Boolean);
			listKey = null;
		} else {
			data[key] = unquote(value);
			listKey = null;
		}
	}
	return { data, body: content.slice(m[0].length), present: true };
}

export function renderFrontmatter(data: Record<string, FrontmatterValue>): string {
	const lines = ["---"];
	for (const [key, value] of Object.entries(data)) {
		if (Array.isArray(value)) {
			if (value.length === 0) lines.push(`${key}: []`);
			else {
				lines.push(`${key}:`);
				for (const v of value) lines.push(`  - ${quote(v)}`);
			}
		} else {
			lines.push(`${key}: ${quote(value)}`);
		}
	}
	lines.push("---");
	return lines.join("\n") + "\n";
}

/**
 * Sets one list key in the note's frontmatter and leaves every other line of the block exactly
 * as it is: properties this parser does not model (nested values, booleans, keys with spaces),
 * comments and quoting all survive. Adds a frontmatter block when the note has none.
 */
export function setFrontmatterList(content: string, key: string, values: string[]): string {
	const rendered = values.length === 0 ? [`${key}: []`] : [`${key}:`, ...values.map((v) => `  - ${quote(v)}`)];
	const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
	if (!m) return `---\n${rendered.join("\n")}\n---\n${content}`;
	const eol = m[0].includes("\r\n") ? "\r\n" : "\n";
	const lines = m[1].split(/\r?\n/);
	const start = lines.findIndex((l) => l.startsWith(`${key}:`));
	if (start < 0) lines.push(...rendered);
	else {
		let end = start + 1;
		// A block list under `key:`; an inline value (`key: [a, b]`) is the one line.
		if (lines[start].slice(key.length + 1).trim() === "") while (end < lines.length && /^\s*-(\s|$)/.test(lines[end])) end++;
		lines.splice(start, end - start, ...rendered);
	}
	const closing = m[0].endsWith("\n") ? eol : "";
	return `---${eol}${lines.join(eol)}${eol}---${closing}${content.slice(m[0].length)}`;
}

/**
 * Reads `\"` and `\\` in a quoted value back as `"` and `\`. Any other backslash is kept as it
 * is, so a value written before 0.1.2 (backslash not doubled) reads the same as it did.
 */
function unquote(s: string): string {
	const t = s.trim();
	if (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) return t.slice(1, -1).replace(/\\(["\\])/g, "$1");
	return t;
}

/**
 * Quotes when YAML would otherwise misread the value (colons, leading symbols, brackets).
 * Inside double quotes YAML reads a backslash as the start of an escape, and one it does not
 * know (`\m` in `$\mathbb{R}$`) makes the whole block invalid, so backslashes are doubled.
 */
function quote(s: string): string {
	if (s === "") return '""';
	if (/^[\d.-]+$/.test(s) && !/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
	if (/[:#[\]{}"'|>&*!%@`,]/.test(s) || /^\s|\s$/.test(s) || /^(true|false|null|yes|no)$/i.test(s)) return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
	return s;
}
