export const SALESFORCE_INDUSTRIES = [
  "Agriculture",
  "Apparel",
  "Banking",
  "Chemicals",
  "Communications",
  "Construction",
  "Consulting",
  "Education",
  "Electronics",
  "Energy",
  "Engineering",
  "Entertainment",
  "Environmental",
  "Finance",
  "Food & Beverage",
  "Government",
  "Hospitality",
  "Insurance",
  "Machinery",
  "Manufacturing",
  "Media",
  "Not For Profit",
  "Other",
  "Recreation",
  "Retail",
  "Shipping",
  "Technology",
  "Telecommunications",
  "Transportation",
  "Utilities",
  "Outsourcing/Offshoring",
  "Environmental Services",
  "Legal Services",
  "IT/Software",
  "IT Services and IT Consulting",
  "Staffing/Recruitment/HR",
  "Wholesale",
  "Automotive",
  "Restaurants",
  "Electrical & Electronic Manufacturing",
  "Hospitality/Tourism",
  "Media & Entertainment",
  "Banking & Financial Services",
  "Biotechnology",
  "Airlines/Aviation",
  "Building Materials",
  "Oil & Energy",
  "Food & Beverages",
  "Packaging & Containers",
  "Sports",
] as const;

export const INDUSTRY_GROUPS = [
  "Consumer/EdTech/Retail",
  "Industrial & Energy",
  "BFSI",
  "HCLS",
  "Other",
] as const;

const consumerEdtechRetail = new Set([
  "Education",
  "Retail",
  "Apparel",
  "Hospitality",
  "Hospitality/Tourism",
  "Restaurants",
  "Food & Beverage",
  "Food & Beverages",
  "Media",
  "Media & Entertainment",
  "Entertainment",
  "Sports",
]);

const industrialEnergy = new Set([
  "Manufacturing",
  "Engineering",
  "Construction",
  "Chemicals",
  "Machinery",
  "Automotive",
  "Building Materials",
  "Electrical & Electronic Manufacturing",
  "Electronics",
  "Energy",
  "Oil & Energy",
  "Utilities",
]);

const bfsi = new Set([
  "Banking",
  "Banking & Financial Services",
  "Finance",
  "Insurance",
]);

const hcls = new Set(["Healthcare", "Biotechnology"]);

export function industryGroupFor(industry: string): (typeof INDUSTRY_GROUPS)[number] {
  if (consumerEdtechRetail.has(industry)) return "Consumer/EdTech/Retail";
  if (industrialEnergy.has(industry)) return "Industrial & Energy";
  if (bfsi.has(industry)) return "BFSI";
  if (hcls.has(industry)) return "HCLS";
  return "Other";
}

export const INDUSTRIES_BY_GROUP = Object.fromEntries(
  INDUSTRY_GROUPS.map((group) => [
    group,
    SALESFORCE_INDUSTRIES.filter((industry) => industryGroupFor(industry) === group),
  ]),
) as Record<(typeof INDUSTRY_GROUPS)[number], string[]>;
