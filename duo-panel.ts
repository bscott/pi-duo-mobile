// Duo Mobile v1 wire contract. Copy this file beside your server facet to opt in.
import { type Ctx, PI_WORKSPACE, plugin, SelectionList, type SelectionRow } from "@earendil-works/pi-roam/v1";

export type Command = {
	title: string;
	op: string;
	target: string;
	item?: string;
	input?: "text" | "dated" | "place";
	prompt?: string;
};
export type Input = { op: string; target: string; item: string; text: string; due: string; place: string };
export type PanelRow = {
	id: string;
	title: string;
	detail?: string;
	badge?: string;
	tone?: "working" | "attention" | "error" | "quiet" | "accent";
	date?: number;
	done?: boolean;
	session?: { id: string; title: string; project: string; status: string; updated: number; conversation: string };
	commands?: Command[];
};
export type PanelSection = { id: string; title: string; rows: PanelRow[]; commands?: Command[] };
export type Panel = { summary: string; sections: PanelSection[]; commands?: Command[] };
export type Extension = {
	title: string;
	subtitle: string;
	symbol: string;
	read(ctx: Ctx): Promise<Panel>;
	perform?(input: Input, ctx: Ctx): Promise<void>;
};
export const DuoPanels = plugin("bscott.duomobile").registry<Extension, ReadonlyMap<string, Extension>>("panels", {
	version: 1,
});

// Only the calling person's visible rows. Don't open workers or read any conversations.
export async function panelRows(selection: string, ctx: Ctx): Promise<readonly SelectionRow[]> {
	const list = await ctx.get(SelectionList, { selection, workspace: PI_WORKSPACE, screen: "bscott.duomobile.panels" });
	const watch = await list.list.watch(ctx);
	watch.start(async () => {});
	try {
		while (watch.value.moreAfter) {
			const size = watch.value.rows.length;
			await list.more(ctx);
			if (watch.value.rows.length <= size) break;
		}
		return watch.value.rows;
	} finally {
		await watch.stop();
	}
}
