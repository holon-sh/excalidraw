import type { Cursor } from "./tools.ts";

type Page = { board: string; client: string };
type Shown = Page & { cursor: Cursor; linger: number; leaving?: NodeJS.Timeout };

const keyOf = ({ board, client }: Page) => `${board}/${client}`;

/** Where everyone is on each board: a page's cursor while the page follows the board, and any cursor for as long as it lingers. */
export class Cursors {
  private readonly shown = new Map<string, Shown>();
  /** How many subscriptions each page follows its board with. */
  private readonly following = new Map<string, number>();
  private readonly left: (page: Page) => void;

  constructor(left: (page: Page) => void) {
    this.left = left;
  }

  /** Shows a cursor, which leaves `linger` milliseconds after its page last set it or stopped following the board. */
  set(page: Page, cursor: Cursor, linger: number) {
    const key = keyOf(page);
    clearTimeout(this.shown.get(key)?.leaving);
    this.shown.set(key, { ...page, cursor, linger });
    this.expire(key);
  }

  follow(page: Page) {
    const key = keyOf(page);
    this.following.set(key, (this.following.get(key) ?? 0) + 1);
    clearTimeout(this.shown.get(key)?.leaving);
  }

  unfollow(page: Page) {
    const key = keyOf(page);
    const rest = (this.following.get(key) ?? 0) - 1;
    if (rest > 0) return void this.following.set(key, rest);
    this.following.delete(key);
    this.expire(key);
  }

  /** The cursors a page is shown: everyone's on its board but its own. */
  seen({ board, client }: Page): Cursor[] {
    return [...this.shown.values()].filter((each) => each.board === board && each.client !== client).map(({ cursor }) => cursor);
  }

  private expire(key: string) {
    const shown = this.shown.get(key);
    if (!shown || this.following.has(key)) return;
    shown.leaving = setTimeout(() => {
      this.shown.delete(key);
      this.left(shown);
    }, shown.linger).unref();
  }
}
