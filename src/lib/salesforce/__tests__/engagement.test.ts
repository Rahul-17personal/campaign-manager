import { describe, expect, it, vi } from "vitest";
import { calculateEngagement } from "../engagement";

describe("calculateEngagement", () => {
  it("classifies email, call, and other task activity", async () => {
    const client = {
      queryAllPages: vi.fn()
        // First request: Tasks.
        .mockResolvedValueOnce([
          { Id: "t1", WhoId: "c1", TaskSubtype: "Email", CreatedDate: "2026-12-10T10:00:00.000Z" },
          { Id: "t2", WhoId: "c1", TaskSubtype: "Call", CreatedDate: "2026-12-11T10:00:00.000Z" },
          { Id: "t3", WhoId: "c2", TaskSubtype: "Task", CreatedDate: "2026-12-12T10:00:00.000Z" },
        ])
        // Second request: EmailMessageRelation rows.
        .mockResolvedValueOnce([
          { Id: "r1", EmailMessageId: "e1", RelationId: "c2" },
        ])
        // Third request: the EmailMessage referenced by the relation.
        .mockResolvedValueOnce([
          { Id: "e1", MessageDate: "2026-12-13T10:00:00.000Z", CreatedDate: "2026-12-13T10:00:00.000Z" },
        ]),
    };

    const result = await calculateEngagement(client as never, ["c1", "c2", "c3"], 90);

    expect(result.c1.emailEngaged).toBe(true);
    expect(result.c1.callEngaged).toBe(true);
    expect(result.c1.taskEngaged).toBe(false);
    expect(result.c2.emailEngaged).toBe(true);
    expect(result.c2.lastEmailAt).toBe("2026-12-13T10:00:00.000Z");
    expect(result.c2.taskEngaged).toBe(true);
    expect(result.c3.emailEngaged || result.c3.callEngaged || result.c3.taskEngaged).toBe(false);
    expect(client.queryAllPages).toHaveBeenCalledTimes(3);
  });

  it("returns empty engagement for empty contact set without querying", async () => {
    const client = { queryAllPages: vi.fn() };
    expect(await calculateEngagement(client as never, [], 90)).toEqual({});
    expect(client.queryAllPages).not.toHaveBeenCalled();
  });

  it("does not query EmailMessage when there are no email relations", async () => {
    const client = {
      queryAllPages: vi.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    };
    const result = await calculateEngagement(client as never, ["c1"], 90);
    expect(result.c1.emailEngaged).toBe(false);
    expect(client.queryAllPages).toHaveBeenCalledTimes(2);
  });
});
