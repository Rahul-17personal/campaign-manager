import { describe, expect, it } from "vitest";
import { collectDescendantRoleIds } from "../campaign-access";

describe("Salesforce campaign role visibility", () => {
  it("returns descendant roles but excludes same-role peers and unrelated branches", () => {
    const roles = [
      { id: "executive", parentRoleId: null },
      { id: "manager-a", parentRoleId: "executive" },
      { id: "manager-b", parentRoleId: "executive" },
      { id: "rep-a", parentRoleId: "manager-a" },
      { id: "rep-b", parentRoleId: "manager-a" },
      { id: "rep-c", parentRoleId: "manager-b" },
      { id: "junior-a", parentRoleId: "rep-a" },
    ];

    expect(collectDescendantRoleIds(roles, "manager-a")).toEqual(["rep-a", "rep-b", "junior-a"]);
  });

  it("handles a cyclic or repeated role relationship without looping", () => {
    const roles = [
      { id: "root", parentRoleId: "child" },
      { id: "child", parentRoleId: "root" },
      { id: "leaf", parentRoleId: "child" },
    ];

    expect(collectDescendantRoleIds(roles, "root")).toEqual(["child", "leaf"]);
  });
});
