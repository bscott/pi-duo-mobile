import assert from "node:assert/strict";
import { it } from "node:test";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { activeRun, pendingInputs, recovery, transcript } from "../transcript.ts";

it("only projects opted-in metadata and never private entry contents", () => {
	const entries = [
		{
			id: 1,
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					model: "Faux",
					usage: { totalTokens: 4500 },
					content: [
						{ type: "thinking", thinking: "private" },
						{ type: "text", text: "Hello" },
						{ type: "toolCall", name: "read", arguments: { path: "private" } },
						{ type: "toolCall", name: "write" },
					],
				},
			],
		},
		{
			id: 2,
			kind: "pi.tool-result",
			model: [{ role: "toolResult", toolName: "read", content: [{ type: "text", text: "private" }], isError: true }],
		},
		{ id: 3, kind: "pi.compaction", model: [{ role: "user", content: "private" }] },
		{ id: 4, kind: "pi.reset", data: "private" },
	];
	const plain = [{ id: 1, author: "Pi", assistant: true, text: "Hello" }];
	assert.deepEqual(transcript(entries), plain);
	assert.deepEqual(transcript(entries, "all"), plain);
	assert.deepEqual(
		transcript(entries, "calls").map((m) => m.text),
		["Hello", "read · write"],
	);
	assert.deepEqual(
		transcript(entries, "results").map((m) => m.author),
		["Pi", "Failed"],
	);
	const shown = transcript(entries, "context,calls,usage,results");
	assert.deepEqual(
		shown.map((m) => m.text),
		[
			"Hello",
			"read · write",
			`${(4500).toLocaleString()} tokens`,
			"read",
			"Conversation compacted",
			"Conversation handed off",
		],
	);
	assert.ok(!JSON.stringify(shown).includes("private"));
});

it("shows queued follow-ups only to their sender, excluding the envelope, chat, expansions and writes", () => {
	const entry = {
		kind: INPUT_ENTRY,
		data: {
			author: { kind: "person", person: "one", name: "One" },
			chat: { messages: 1 },
			mentions: [{ blocks: 1 }],
		},
	};
	const input = {
		id: 22,
		mode: "followUp",
		entry,
		content: ["sender", "chat", "second question", "expanded notes"].map((text) => ({ type: "text", text })),
	};
	const doc = { items: [input, { ...input, mode: "write" }] };
	assert.deepEqual(pendingInputs(doc, "two"), []);
	assert.deepEqual(pendingInputs(doc, "one"), [
		{ id: -23, author: "You · Queued", assistant: false, text: "second question", queued: true },
	]);
	assert.deepEqual(pendingInputs(undefined, "one"), []);
	const rich = pendingInputs(doc, "one", true);
	assert.equal(rich[0]?.plain, false);
	assert.equal(rich[0]?.text, "second question");
	assert.deepEqual(recovery([{ item: 22, said: "suggestion", mentions: [{ subject: "private" }] }]), [{ item: 22 }]);
	assert.deepEqual(recovery([{ item: 23, said: "x".repeat(12001), mentions: [] }]), [{ item: 23 }]);
});

it("keeps the stop target across tool rounds but not across runs", () => {
	assert.equal(activeRun(undefined), undefined);
	assert.equal(activeRun({ runFailure: { taskId: 3 } }), undefined);
	assert.equal(activeRun({ run: { inputs: [7], taskId: 3 } }), "s:7");
	assert.equal(activeRun({ run: { inputs: [7, 8], taskId: 9 } }), "s:7");
	assert.equal(activeRun({ run: { inputs: [], taskId: 9 } }), "t:9");
	assert.equal(activeRun({ run: { inputs: [10], taskId: 9 } }), "s:10");
});
