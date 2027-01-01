import { describe, expect, it } from "vitest";
import { searchPage } from "../src/mcp/search-page.js";

describe("search_sessions rows for agents", () => {
  it("cuts a long summary at a word boundary and keeps short ones and every other field", () => {
    const long = `${"The session migrated the archive and measured the search. ".repeat(10)}`;
    const page = searchPage({ items: [{ id: "a", summary: long, highlight: "best passage" }, { id: "b", summary: "Short." }, { id: "c" }], nextCursor: null }, 10);
    const [first, second, third] = page.items as Record<string, unknown>[];
    expect((first!.summary as string).length).toBeLessThanOrEqual(201);
    expect(first!.summary).toMatch(/\S…$/u);
    expect(long.startsWith((first!.summary as string).slice(0, -1))).toBe(true);
    expect(first!.highlight).toBe("best passage");
    expect(second!.summary).toBe("Short.");
    expect(third).toEqual({ id: "c" });
    expect(page).not.toHaveProperty("nextCursor");
    expect(page).toMatchObject({ limit: 10, returned: 3, truncated: false });
  });
});
