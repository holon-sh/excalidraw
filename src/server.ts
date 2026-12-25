import { randomUUID } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { getContext } from "holon-sh/context";
import { createPage } from "holon-sh/page";
import { Boards } from "./boards.ts";
import { Cursors } from "./cursors.ts";
import descriptor from "../server.json" with { type: "json" };
import { describe, draw, erase } from "./shapes.ts";
import { bucket, memory } from "./store.ts";
import { type Change, changed, type Cursor, type Element, tools } from "./tools.ts";

// Holon reads the server's name, its version, its settings and the hosts it
// may reach from server.json, so the server takes its name and version there too.
const { name, title, description, version, websiteUrl, icons } = descriptor;

export const frontend = new URL("../dist/web/", import.meta.url);
// The page loads Excalidraw, React and fonts from esm.sh.
const page = createPage(new URL("../dist/mcp/index.html", import.meta.url), { csp: { resourceDomains: ["https://esm.sh"] } });
const kept = bucket(process.env) ?? memory();
const boards = new Boards(kept);
const events = new EventsExtension();
/** Tells every other page on a board what `by` changed, as the `board.changed` event. */
const changes = events.registerEvent("board.changed", {
  ...changed,
  emitOnly: true,
  match: (_, { _meta }, page) => _meta?.board === page.board && _meta.by !== page.client,
  onSubscribe: (_, page) => cursors.follow(page),
  onUnsubscribe: (_, page) => cursors.unfollow(page),
});
const tell = (board: string, by: string | undefined, data: Change) => changes.emit({ data, _meta: { board, by } });
const cursors = new Cursors(({ board, client }) => void tell(board, client, { gone: [client] }));
/** A person's cursor stays this long after their page stopped following the board, or last sent it if it never did. */
const PERSON_LINGERS = 15_000;
/** An agent's cursor stays this long on what it drew. */
const AGENT_LINGERS = 5000;

/** Stores the elements that win over the board's copies, and tells the other pages on the board. */
async function store(board: string, elements: Element[], by?: string) {
  const stored = await boards.merge(board, elements);
  if (stored.elements.length) await tell(board, by, stored);
  return stored;
}

/** Shows where someone is on a board, and tells the other pages on it. */
function point(page: { board: string; client: string }, cursor: Cursor, linger: number) {
  cursors.set(page, cursor, linger);
  return tell(page.board, page.client, { cursors: [cursor] });
}

const result = <Output extends object>(output: Output, text = JSON.stringify(output)) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: output,
});

function createServer() {
  const server = new McpServer({ name, title, description, version, websiteUrl, icons }, { extensions: [events, page] });
  server.registerTool("read_board", { ...tools.read_board, _meta: page.meta }, async ({ board = randomUUID().slice(0, 8) }, ctx) => {
    // The page is mounted at the app's root.
    const { origin } = getContext(ctx.http!);
    return result({ board, url: `${origin}/?board=${board}`, shapes: describe(await boards.elements(board)) });
  });
  server.registerTool("draw", tools.draw, async ({ board, ...drawing }) => {
    const { ids, elements } = draw(await boards.elements(board), drawing);
    await store(board, elements);
    const last = elements.find(({ id }) => id === ids.at(-1));
    if (last) {
      const [x, y] = [last.x + last.width / 2, last.y + last.height / 2];
      await point({ board, client: "agent" }, { id: "agent", name: "Agent", x, y, selected: ids }, AGENT_LINGERS);
    }
    return result({ ids });
  });
  server.registerTool("erase", tools.erase, async ({ board, ids }) => {
    const erased = erase(await boards.elements(board), ids);
    await store(board, erased.elements);
    return result({ ids: erased.ids });
  });
  server.registerTool("sync", tools.sync, async ({ board, client, since, elements, presence }) => {
    const stored = await store(board, elements, client);
    if (presence) await point({ board, client }, { id: client, ...presence }, PERSON_LINGERS);
    // A page subscribed to the board's changes is told the rest there.
    const changed = since === undefined ? { seq: stored.seq, elements: [] } : await boards.since(board, since);
    const others = changed.elements.filter((element) => !stored.elements.includes(element));
    return result(
      { epoch: boards.epoch, seq: changed.seq, elements: others, cursors: cursors.seen({ board, client }) },
      `${stored.elements.length} stored, ${others.length} returned`,
    );
  });
  server.registerTool("put_image", tools.put_image, async ({ board, id, dataURL }) => {
    await kept.write(`${board}/${id}`, dataURL);
    return result({});
  });
  server.registerTool("get_image", tools.get_image, async ({ board, id }) => {
    const dataURL = await kept.read(`${board}/${id}`);
    return result({ dataURL }, dataURL ? "The image's file." : "The board has no such file.");
  });
  return server;
}

export default createMcpHandler(createServer);
