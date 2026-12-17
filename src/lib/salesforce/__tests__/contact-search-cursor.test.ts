import { describe, expect, it, vi } from "vitest";
import { createContactSearchCursor, readContactSearchCursor } from "../contact-search-cursor";

describe("Salesforce contact search cursor", () => {
  it("returns contacts in 100-record pages and continues with Salesforce query locators", async () => {
    const firstRecords = Array.from({ length: 150 }, (_, index) => ({ Id: `C${index}` }));
    const nextRecords = Array.from({ length: 100 }, (_, index) => ({ Id: `C${index + 150}` }));
    const client = {
      queryMore: vi.fn().mockResolvedValue({
        records: nextRecords,
        totalSize: 250,
        done: true,
      }),
    };

    const first = await createContactSearchCursor(
      "user-1",
      {
        records: firstRecords,
        totalSize: 250,
        done: false,
        nextRecordsUrl: "/services/data/v65.0/query/locator-1",
      },
      client as never,
    );

    expect(first.records).toHaveLength(100);
    expect(first.totalSize).toBe(250);
    expect(first.nextCursor).toBeTruthy();

    const second = await readContactSearchCursor(first.nextCursor!, "user-1", client as never);
    expect(second.records).toHaveLength(100);
    expect(second.records[0].Id).toBe("C100");
    expect(second.records[99].Id).toBe("C199");
    expect(second.nextCursor).toBeTruthy();
    expect(client.queryMore).toHaveBeenCalledTimes(1);

    const third = await readContactSearchCursor(second.nextCursor!, "user-1", client as never);
    expect(third.records).toHaveLength(50);
    expect(third.records[0].Id).toBe("C200");
    expect(third.records[49].Id).toBe("C249");
    expect(third.nextCursor).toBeNull();
    expect(client.queryMore).toHaveBeenCalledTimes(1);
  });

  it("keeps Account overview cursors separate from Contact table cursors", async () => {
    const client = {
      queryMore: vi.fn().mockResolvedValue({ records: [], totalSize: 1, done: true }),
    };
    const accountPage = await createContactSearchCursor(
      "user-1",
      {
        records: [{ Id: "001000000000001" }],
        totalSize: 2,
        done: false,
        nextRecordsUrl: "/services/data/v65.0/query/account-locator",
      },
      client as never,
      10,
      "accounts",
    );

    await expect(
      readContactSearchCursor(accountPage.nextCursor ?? "missing", "user-1", client as never),
    ).rejects.toThrow("SEARCH_CURSOR_SCOPE_MISMATCH");
    expect(accountPage.records).toEqual([{ Id: "001000000000001" }]);
    await expect(
      readContactSearchCursor(accountPage.nextCursor!, "user-1", client as never, "accounts"),
    ).resolves.toMatchObject({ records: [], nextCursor: null });
  });

  it("does not allow a different authenticated user to use a search cursor", async () => {
    const client = { queryMore: vi.fn() };
    const first = await createContactSearchCursor(
      "owner-user",
      { records: Array.from({ length: 101 }, (_, index) => ({ Id: `C${index}` })), totalSize: 101, done: true },
      client as never,
    );

    await expect(
      readContactSearchCursor(first.nextCursor!, "other-user", client as never),
    ).rejects.toThrow("SEARCH_CURSOR_FORBIDDEN");
  });
});
