import { z } from "zod";

export const campaignFilterSchema = z.object({
  team: z.string().trim().max(100).optional().default(""),
  campaignType: z.string().trim().max(100).optional().default(""),
  // "regions" remains as a legacy alias for country filters from older AI prompts.
  regions: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  countries: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  states: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  timeZones: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  hqRegions: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
  industries: z.array(z.string().trim().min(1).max(100)).default([]),
  lookbackDays: z.number().int().min(1).max(730).default(90),
});
export type CampaignFilters = z.infer<typeof campaignFilterSchema>;

export const promptResultSchema = z.object({
  team: z.string().max(100).default(""),
  campaignType: z.string().max(100).default(""),
  regions: z.array(z.string().max(100)).max(50).default([]),
  countries: z.array(z.string().max(100)).max(50).default([]),
  states: z.array(z.string().max(100)).max(50).default([]),
  timeZones: z.array(z.string().max(100)).max(50).default([]),
  hqRegions: z.array(z.string().max(100)).max(50).default([]),
  industries: z.array(z.string().max(100)).max(50).default([]),
  lookbackDays: z.number().int().min(1).max(730).default(90),
});
