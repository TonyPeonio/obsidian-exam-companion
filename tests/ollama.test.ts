import { describe, expect, it } from "vitest";
import { OllamaClient, explainOllamaError, ndjson } from "../src/core/ollama";

function streamOf(lines: object[]): ReadableStream<Uint8Array> {
	const enc = new TextEncoder();
	const text = lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
	return new ReadableStream({
		start(controller) {
			controller.enqueue(enc.encode(text.slice(0, 9)));
			controller.enqueue(enc.encode(text.slice(9)));
			controller.close();
		},
	});
}

const fakeFetch = (handler: (url: string, init?: RequestInit) => Response) => ((url: string | URL | Request, init?: RequestInit) => Promise.resolve(handler(String(url), init))) as typeof fetch;

describe("OllamaClient", () => {
	it("streams chat content and lists models", async () => {
		let body = "";
		const client = new OllamaClient(
			() => "http://x/",
			fakeFetch((url, init) => {
				if (url.endsWith("/api/chat")) {
					body = String(init?.body);
					return new Response(streamOf([{ message: { content: "Q: a" } }, { message: { content: "\nA: b" } }, { done: true }]));
				}
				// Ollama answers POST to /api/tags and /api/version with 405, so those must be GET.
				if (url.endsWith("/api/tags") || url.endsWith("/api/version")) {
					if (init?.method !== "GET" || init.body !== undefined) return new Response("405 method not allowed", { status: 405 });
					return new Response(url.endsWith("/api/tags") ? JSON.stringify({ models: [{ name: "qwen3.5:9b", size: 1, capabilities: ["tools"] }] }) : JSON.stringify({ version: "0.40.15" }));
				}
				return new Response("{}", { status: 404 });
			}),
		);
		expect(await client.version()).toBe("0.40.15");
		const deltas: string[] = [];
		const text = await client.chat({ model: "m", messages: [{ role: "user", content: "hi" }], think: false, options: { num_ctx: 8192 }, onDelta: (d) => deltas.push(d) });
		expect(text).toBe("Q: a\nA: b");
		expect(deltas).toEqual(["Q: a", "\nA: b"]);
		expect(JSON.parse(body)).toMatchObject({ model: "m", stream: true, think: false, options: { num_ctx: 8192 } });
		expect(await client.listModels()).toEqual([{ name: "qwen3.5:9b", size: 1, capabilities: ["tools"] }]);
	});

	it("falls back to the non-streaming poster and explains errors", async () => {
		const client = new OllamaClient(
			() => "http://x",
			fakeFetch(() => {
				throw new TypeError("Failed to fetch");
			}),
			async () => ({ status: 200, text: JSON.stringify({ message: { content: "Q: a\nA: b" } }) }),
		);
		expect(await client.chat({ model: "m", messages: [] })).toBe("Q: a\nA: b");
		const down = new OllamaClient(
			() => "http://x",
			fakeFetch(() => {
				throw new TypeError("Failed to fetch");
			}),
		);
		await expect(down.chat({ model: "m", messages: [] })).rejects.toThrow(/Cannot reach Ollama/);
		// Node's fetch says only "fetch failed"; the reason is in `cause`.
		const reset = new OllamaClient(
			() => "http://x",
			fakeFetch(() => {
				throw new TypeError("fetch failed", { cause: { code: "ECONNRESET", message: "read ECONNRESET" } });
			}),
		);
		await expect(reset.chat({ model: "m", messages: [] })).rejects.toThrow(/fetch failed: ECONNRESET/);
		expect(explainOllamaError(new Error('model "qwen3.5:9b" not found, try pulling it first'), "qwen3.5:9b", "http://x")).toMatch(/ollama pull qwen3.5:9b/);
		expect(explainOllamaError(new Error("Cannot reach Ollama at http://x"), "m", "http://x")).toMatch(/Start Ollama/);
	});

	it("says Ollama cannot be reached when the fallback request fails too, and names a server that is not Ollama", async () => {
		// What Obsidian does with Ollama stopped: fetch fails, then requestUrl rejects as well.
		const down = new OllamaClient(
			() => "http://localhost:11434",
			fakeFetch(() => {
				throw new TypeError("Failed to fetch");
			}),
			async () => {
				throw new Error("net::ERR_CONNECTION_REFUSED");
			},
		);
		const err: unknown = await down.chat({ model: "m", messages: [] }).catch((e: unknown) => e);
		expect(explainOllamaError(err, "m", "http://localhost:11434")).toBe("Cannot reach Ollama at http://localhost:11434. Start Ollama or fix the URL in settings.");
		await expect(down.version()).rejects.toThrow(/Cannot reach Ollama at http:\/\/localhost:11434/);
		// The URL points at something else that answers with a web page.
		const other = new OllamaClient(
			() => "http://x",
			fakeFetch(() => {
				throw new TypeError("Failed to fetch");
			}),
			async () => ({ status: 200, text: "<html>router login</html>" }),
		);
		await expect(other.chat({ model: "m", messages: [] })).rejects.toThrow(/did not answer like Ollama/);
		await expect(other.version()).rejects.toThrow(/did not answer like Ollama/);
	});

	it("parses ndjson across chunk boundaries", async () => {
		const out = [];
		for await (const o of ndjson(streamOf([{ a: 1 }, { b: 2 }]))) out.push(o);
		expect(out).toEqual([{ a: 1 }, { b: 2 }]);
	});
});
