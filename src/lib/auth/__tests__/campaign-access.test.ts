import { describe, expect, it } from "vitest";
import { collectDescendantRoleIds, isCampaignManagerAdminProfile } from "../campaign-access";

describe("Salesforce campaign role visibility", () => {
  it("recognizes trusted Salesforce system administrator profile names only", () => {
    expect(isCampaignManagerAdminProfile("System Administrator")).toBe(true);
    expect(isCampaignManagerAdminProfile("Super Admin")).toBe(true);
    expect(isCampaignManagerAdminProfile("Super Administrator")).toBe(true);
    expect(isCampaignManagerAdminProfile("Standard User")).toBe(false);
    expect(isCampaignManagerAdminProfile("Marketing User")).toBe(false);
    expect(isCampaignManagerAdminProfile(null)).toBe(false);
  });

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
