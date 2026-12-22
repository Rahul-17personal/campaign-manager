 "use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, ArrowRight, ArrowUpDown, BarChart3, Building2, Check, ChevronDown, CircleHelp, Filter, Mail, Phone, RefreshCw, Search, Sparkles, Users, X } from "lucide-react";
import { INDUSTRIES_BY_GROUP, INDUSTRY_GROUPS, SALESFORCE_INDUSTRIES } from "@/lib/campaigns/industry-options";
import { MAX_CAMPAIGN_CONTACTS } from "@/lib/campaigns/limits";

type Filters = { team: string; campaignType: string; countries: string[]; industries: string[]; industryGroups: string[]; lookbackDays: number };
type Contact = {
  id: string; accountId: string; name: string; firstName: string; lastName: string;
  email: string; phone: string; mobilePhone: string; title: string; hasOptedOutOfEmail: boolean; doNotCall: boolean;
  engaged: boolean; engagement: {
    emailEngaged: boolean; lastEmailAt: string | null; callEngaged: boolean; lastCallAt: string | null;
    taskEngaged: boolean; lastTaskAt: string | null;
  };
};
type Account = { id: string; name: string; industry: string; region: string; state: string; timeZone: string; hqRegion: string; contacts: Contact[] };
type AccountOverviewRow = {
  id: string; name: string; industry: string; region: string; state: string;
  timeZone: string; hqRegion: string;
  totalContacts: number | null; engagedContacts: number | null; notEngagedContacts: number | null;
};
type AccountListFilters = {
  search: string;
  states: string[];
  timeZones: string[];
  hqRegions: string[];
  minContacts: string;
  maxContacts: string;
  minEngaged: string;
  maxEngaged: string;
  minNotEngaged: string;
  maxNotEngaged: string;
  sortBy: "name" | "contacts-desc" | "contacts-asc" | "engaged-desc" | "engaged-asc" | "not-engaged-desc" | "not-engaged-asc";
};
const initialAccountListFilters: AccountListFilters = {
  search: "", states: [], timeZones: [], hqRegions: [],
  minContacts: "", maxContacts: "",
  minEngaged: "", maxEngaged: "",
  minNotEngaged: "", maxNotEngaged: "",
  sortBy: "not-engaged-desc",
};
type AccountOverviewSummary = {
  totalContacts: number;
  engaged: number;
  notEngaged: number;
  emailEngaged: number;
  callEngaged: number;
  taskEngaged: number;
  byAccount?: Record<string, {
    totalContacts: number;
    engagedContacts: number;
    notEngagedContacts: number;
  }>;
};
type AccountOverviewResponse = {
  accounts: AccountOverviewRow[];
  totalAccounts: number;
  metricsSummary: AccountOverviewSummary | null;
  nextCursor: string | null;
  metricsJobId: string;
  metricsStatus: "queued" | "running" | "completed" | "failed";
  metricsProcessed: number;
  metricsTotal: number;
  metricsError?: string;
  warnings?: string[];
};
type SearchResponse = {
  accounts: Account[];
  contacts: Contact[];
  totalSize: number;
  totalAccounts: number;
  loadedCount: number;
  nextCursor: string | null;
  metricsJobId: string | null;
  metricsStatus: "queued" | "running" | "completed" | "failed";
  metricsProcessed: number;
  metricsTotal: number;
  metricsError?: string;
  warnings?: string[];
  summary: { totalContacts: number; engaged: number; notEngaged: number; emailEngaged: number; callEngaged: number; taskEngaged: number; excludedFromEmail: number; excludedFromCalling: number };
};

type EligibilityResponse = {
  channel: "email" | "call";
  selectedCount: number;
  verificationAvailable: boolean;
  eligibleIds: string[];
  excluded: Array<{ id: string; name: string; reasons: string[] }>;
  message?: string;
};
type SavedCampaignInfo = {
  id: string;
  name: string;
  channel: "EMAIL" | "CALL";
  status: string;
  salesforceSyncStatus: "PENDING" | "IN_PROGRESS" | "PARTIAL" | "COMPLETED" | "FAILED";
  salesforceCampaignId?: string | null;
  contactCount: number;
};
type CampaignMetadata = {
  objectCreateable: boolean;
  campaignOwner: string;
  fields: Record<string, {
    label: string;
    available: boolean;
    type: string | null;
    required: boolean;
    picklistValues: Array<{ label: string; value: string }>;
  }>;
  parentCampaigns: Array<{ id: string; name: string }>;
  campaignMemberRecordTypes: Array<{ id: string; name: string }>;
};
type CampaignDetailsState = {
  type: string;
  status: string;
  isActive: boolean;
  startDate: string;
  endDate: string;
  description: string;
  parentId: string;
  campaignMemberRecordTypeId: string;
  currencyIsoCode: string;
  budgetedCost: string;
  actualCost: string;
  expectedResponse: string;
  expectedRevenue: string;
  numSent: string;
};
const initialCampaignDetails: CampaignDetailsState = {
  type: "",
  status: "",
  isActive: true,
  startDate: "",
  endDate: "",
  description: "",
  parentId: "",
  campaignMemberRecordTypeId: "",
  currencyIsoCode: "",
  budgetedCost: "",
  actualCost: "",
  expectedResponse: "",
  expectedRevenue: "",
  numSent: "",
};

type CampaignSyncResult = {
  salesforceCampaignId: string;
  syncStatus: "COMPLETED" | "PARTIAL" | "FAILED";
  syncedCount: number;
  failedCount: number;
  alreadyPresentCount: number;
  selectedAccountCount: number;
  syncedAccountCount: number;
  failedAccountCount: number;
  alreadyPresentAccountCount: number;
  accountSyncStatus: "NOT_CHECKED" | "NOT_ENABLED" | "COMPLETED" | "PARTIAL" | "FAILED";
  accountSyncError: string | null;
  message: string;
};


function mergeContactPages(previous: SearchResponse, next: SearchResponse): SearchResponse {
  const contactsById = new Map<string, Contact>();
  for (const contact of [...previous.contacts, ...next.contacts]) contactsById.set(contact.id, contact);

  const accountsById = new Map<string, Account>();
  for (const account of [...previous.accounts, ...next.accounts]) {
    const existing = accountsById.get(account.id);
    if (!existing) {
      accountsById.set(account.id, { ...account, contacts: [...account.contacts] });
      continue;
    }
    const accountContacts = new Map<string, Contact>();
    for (const contact of [...existing.contacts, ...account.contacts]) accountContacts.set(contact.id, contact);
    existing.contacts = [...accountContacts.values()];
  }

  const contacts = [...contactsById.values()];
  return {
    ...previous,
    accounts: [...accountsById.values()],
    contacts,
    loadedCount: contacts.length,
    nextCursor: next.nextCursor,
    warnings: [...new Set([...(previous.warnings ?? []), ...(next.warnings ?? [])])],
  };
}

const initialFilters: Filters = {
  team: "", campaignType: "", countries: [],
  industries: [], industryGroups: [], lookbackDays: 90,
};

export function CampaignWorkspace({ username, salesforceUserId }: { username: string; salesforceUserId: string }) {
  const router = useRouter();
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [countryOptions, setCountryOptions] = useState<string[]>([]);
  const [stateOptions, setStateOptions] = useState<string[]>([]);
  const [timeZoneOptions, setTimeZoneOptions] = useState<string[]>([]);
  const [hqRegionOptions, setHqRegionOptions] = useState<string[]>([]);
  const [countryOptionsLoading, setCountryOptionsLoading] = useState(true);
  const [countryOptionsError, setCountryOptionsError] = useState("");
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [loadingAi, setLoadingAi] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SearchResponse | null>(null);
  const [stage, setStage] = useState<"filters" | "accounts" | "contacts">("filters");
  const [accountOverview, setAccountOverview] = useState<AccountOverviewResponse | null>(null);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>([]);
  const [accountListFilters, setAccountListFilters] = useState<AccountListFilters>(initialAccountListFilters);
  const [loadingAccountMore, setLoadingAccountMore] = useState(false);
  const [loadingNext, setLoadingNext] = useState(false);
  const [tab, setTab] = useState("all");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [autoSelecting, setAutoSelecting] = useState(false);
  const [checkingChannel, setCheckingChannel] = useState<"email" | "call" | null>(null);
  const [emailEligibility, setEmailEligibility] = useState<EligibilityResponse | null>(null);
  const [callEligibility, setCallEligibility] = useState<EligibilityResponse | null>(null);
  const [campaignName, setCampaignName] = useState("");
  const [campaignChannel, setCampaignChannel] = useState<"EMAIL" | "CALL">("EMAIL");
  const [campaignDetails, setCampaignDetails] = useState<CampaignDetailsState>(initialCampaignDetails);
  const [campaignMetadata, setCampaignMetadata] = useState<CampaignMetadata | null>(null);
  const [campaignMetadataLoading, setCampaignMetadataLoading] = useState(true);
  const [campaignMetadataError, setCampaignMetadataError] = useState("");
  const [savingCampaign, setSavingCampaign] = useState(false);
  const [savedCampaign, setSavedCampaign] = useState<SavedCampaignInfo | null>(null);
  const [syncingCampaign, setSyncingCampaign] = useState(false);
  const [campaignSyncResult, setCampaignSyncResult] = useState<CampaignSyncResult | null>(null);
  const selectionTouchedRef = useRef(false);
  const autoSelectionRunRef = useRef(0);

  const visibleContacts = useMemo(() => {
    let items = result?.contacts ?? [];
    if (tab === "email") items = items.filter((c) => c.engagement.emailEngaged);
    if (tab === "call") items = items.filter((c) => c.engagement.callEngaged);
    if (tab === "task") items = items.filter((c) => c.engagement.taskEngaged);
    if (tab === "not") items = items.filter((c) => !c.engaged);
    if (tab === "email-eligible") items = items.filter((c) => !c.hasOptedOutOfEmail);
    if (tab === "call-eligible") items = items.filter((c) => Boolean(c.mobilePhone.trim()) && !c.doNotCall && !c.engaged);
    const term = search.toLowerCase().trim();
    if (term) items = items.filter((c) => [c.name, c.email, c.phone, c.mobilePhone, c.title].some((v) => v.toLowerCase().includes(term)));
    return items;
  }, [result, tab, search]);

  const visibleAccounts = useMemo(() => {
    const accounts = accountOverview?.accounts ?? [];
    const term = accountListFilters.search.trim().toLowerCase();

    const inRange = (value: number | null, minText: string, maxText: string) => {
      if (value === null) return !minText && !maxText;
      const min = minText.trim() === "" ? null : Number(minText);
      const max = maxText.trim() === "" ? null : Number(maxText);
      if (min !== null && Number.isFinite(min) && value < min) return false;
      if (max !== null && Number.isFinite(max) && value > max) return false;
      return true;
    };

    const filtered = accounts.filter((account) => {
      const accountRegion = [account.region, account.state].filter(Boolean).join(", ");
      if (term && ![account.name, account.industry, accountRegion, account.timeZone, account.hqRegion].some((value) => value.toLowerCase().includes(term))) return false;
      if (accountListFilters.states.length && !accountListFilters.states.includes(account.state)) return false;
      if (accountListFilters.timeZones.length && !accountListFilters.timeZones.includes(account.timeZone)) return false;
      if (accountListFilters.hqRegions.length && !accountListFilters.hqRegions.includes(account.hqRegion)) return false;
      if (!inRange(account.totalContacts, accountListFilters.minContacts, accountListFilters.maxContacts)) return false;
      if (!inRange(account.engagedContacts, accountListFilters.minEngaged, accountListFilters.maxEngaged)) return false;
      if (!inRange(account.notEngagedContacts, accountListFilters.minNotEngaged, accountListFilters.maxNotEngaged)) return false;
      return true;
    });

    const valueForSort = (account: AccountOverviewRow) => {
      if (accountListFilters.sortBy.startsWith("contacts")) return account.totalContacts ?? -1;
      if (accountListFilters.sortBy.startsWith("engaged")) return account.engagedContacts ?? -1;
      if (accountListFilters.sortBy.startsWith("not-engaged")) return account.notEngagedContacts ?? -1;
      return 0;
    };
    return [...filtered].sort((a, b) => {
      if (accountListFilters.sortBy === "name") return a.name.localeCompare(b.name);
      const aValue = valueForSort(a);
      const bValue = valueForSort(b);
      if (accountListFilters.sortBy.endsWith("-asc")) {
        return aValue - bValue || a.name.localeCompare(b.name);
      }
      return bValue - aValue || a.name.localeCompare(b.name);
    });
  }, [accountOverview?.accounts, accountListFilters]);

  useEffect(() => {
    let cancelled = false;
    async function loadCampaignMetadata() {
      setCampaignMetadataLoading(true);
      setCampaignMetadataError("");
      try {
        const response = await fetch("/api/campaigns/metadata", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load Salesforce Campaign fields.");
        if (!cancelled) {
          const metadata = data as CampaignMetadata;
          setCampaignMetadata(metadata);
          const statusOptions = metadata.fields.Status?.picklistValues ?? [];
          const currencyOptions = metadata.fields.CurrencyIsoCode?.picklistValues ?? [];
          setCampaignDetails((previous) => ({
            ...previous,
            status: previous.status || (statusOptions.find((option) => option.value === "Planned")?.value ?? statusOptions[0]?.value ?? ""),
            currencyIsoCode: previous.currencyIsoCode || (currencyOptions.length === 1 ? currencyOptions[0].value : ""),
          }));
        }
      } catch (error) {
        if (!cancelled) setCampaignMetadataError(error instanceof Error ? error.message : "Could not load Salesforce Campaign fields.");
      } finally {
        if (!cancelled) setCampaignMetadataLoading(false);
      }
    }
    void loadCampaignMetadata();
    return () => { cancelled = true; };
  }, []);

  const countrySelectionKey = [...filters.countries].sort().join("\u001f");

  useEffect(() => {
    let cancelled = false;
    async function loadCountryOptions() {
      setCountryOptionsLoading(true);
      setCountryOptionsError("");
      try {
        const params = new URLSearchParams();
        const selectedCountries = countrySelectionKey ? countrySelectionKey.split("\u001f") : [];
        selectedCountries.forEach((country) => params.append("country", country));
        const query = params.toString();
        const response = await fetch("/api/accounts/filter-options" + (query ? "?" + query : ""), { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not load countries.");
        if (!cancelled) {
          const toOptions = (values: unknown) => Array.isArray(values)
            ? values.filter((value: unknown): value is string => typeof value === "string" && value.trim().length > 0)
            : [];
          const nextCountries = toOptions(data.countries);
          const nextStates = toOptions(data.states);
          const nextTimeZones = toOptions(data.timeZones);
          const nextHqRegions = toOptions(data.hqRegions);
          setCountryOptions(nextCountries);
          setStateOptions(nextStates);
          setTimeZoneOptions(nextTimeZones);
          setHqRegionOptions(nextHqRegions);
          // Remove stale dependent selections when the selected Country changes.
          setAccountListFilters((previous) => ({
            ...previous,
            states: previous.states.filter((value) => nextStates.includes(value)),
            timeZones: previous.timeZones.filter((value) => nextTimeZones.includes(value)),
            hqRegions: previous.hqRegions.filter((value) => nextHqRegions.includes(value)),
          }));
        }
      } catch (error) {
        if (!cancelled) {
          setCountryOptionsError(error instanceof Error ? error.message : "Could not load Account filter options from Salesforce.");
        }
      } finally {
        if (!cancelled) setCountryOptionsLoading(false);
      }
    }
    void loadCountryOptions();
    return () => { cancelled = true; };
  }, [countrySelectionKey]);

  useEffect(() => {
    const jobId = result?.metricsJobId;
    if (!jobId || result?.metricsStatus === "completed" || result?.metricsStatus === "failed") return;

    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const response = await fetch(`/api/accounts/metrics?jobId=${encodeURIComponent(jobId)}`, {
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not retrieve audience analytics status.");
        if (cancelled) return;

        setResult((previous) => {
          if (!previous || previous.metricsJobId !== jobId) return previous;
          return {
            ...previous,
            metricsStatus: data.status,
            metricsProcessed: data.processedContacts,
            metricsTotal: data.totalContacts,
            summary: data.summary ? { ...previous.summary, ...data.summary } : previous.summary,
            ...(data.error ? { metricsError: data.error } : {}),
          };
        });

        if (data.status === "queued" || data.status === "running") {
          timeout = setTimeout(poll, 2000);
        }
      } catch (error) {
        if (cancelled) return;
        setResult((previous) => previous?.metricsJobId === jobId
          ? {
              ...previous,
              metricsStatus: "failed",
              metricsError: error instanceof Error ? error.message : "Audience analytics failed.",
            }
          : previous);
      }
    };

    timeout = setTimeout(poll, 500);
    return () => {
      cancelled = true;
      if (timeout) clearTimeout(timeout);
    };
  }, [result?.metricsJobId]);

  useEffect(() => {
    const jobId = accountOverview?.metricsJobId;
    if (!jobId || accountOverview?.metricsStatus === "completed" || accountOverview?.metricsStatus === "failed") return;

    let cancelled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch(`/api/accounts/metrics?jobId=${encodeURIComponent(jobId)}`, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not retrieve Account metrics.");
        if (cancelled) return;

        const byAccount = data.summary?.byAccount ?? {};
        setAccountOverview((previous) => {
          if (!previous || previous.metricsJobId !== jobId) return previous;
          return {
            ...previous,
            metricsStatus: data.status,
            metricsProcessed: data.processedContacts,
            metricsTotal: data.totalContacts,
            metricsSummary: data.summary ?? previous.metricsSummary,
            ...(data.error ? { metricsError: data.error } : {}),
            accounts: previous.accounts.map((account) => {
              const metrics = byAccount[account.id];
              if (metrics) {
                return {
                  ...account,
                  totalContacts: metrics.totalContacts,
                  engagedContacts: metrics.engagedContacts,
                  notEngagedContacts: metrics.notEngagedContacts,
                };
              }
              return data.status === "completed"
                ? { ...account, totalContacts: 0, engagedContacts: 0, notEngagedContacts: 0 }
                : account;
            }),
          };
        });
        if (data.status === "queued" || data.status === "running") timeout = setTimeout(poll, 2000);
      } catch (error) {
        if (cancelled) return;
        setAccountOverview((previous) => previous?.metricsJobId === jobId
          ? { ...previous, metricsStatus: "failed", metricsError: error instanceof Error ? error.message : "Account metrics failed." }
          : previous);
      }
    };
    timeout = setTimeout(poll, 500);
    return () => {
      cancelled = true;
      if (timeout) clearTimeout(timeout);
    };
  }, [accountOverview?.metricsJobId]);

  function toggleValue(key: "countries" | "industries" | "industryGroups", value: string) {
    setFilters((prev) => ({ ...prev, [key]: prev[key].includes(value) ? prev[key].filter((v) => v !== value) : [...prev[key], value] }));
  }
  async function parsePrompt() {
    if (!prompt.trim()) return;
    setLoadingAi(true); setError("");
    try {
      const response = await fetch("/api/campaigns/parse", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not interpret that request.");
      const suggested = data.filters ?? {};
      setFilters({
        ...initialFilters,
        team: suggested.team ?? "",
        campaignType: suggested.campaignType ?? "",
        countries: [...new Set([...(suggested.countries ?? []), ...(suggested.regions ?? [])])],
        industries: suggested.industries ?? [],
        industryGroups: [],
        lookbackDays: suggested.lookbackDays ?? 90,
      });
      setAccountListFilters((previous) => ({
        ...previous,
        states: suggested.states ?? [],
        timeZones: suggested.timeZones ?? [],
        hqRegions: suggested.hqRegions ?? [],
      }));
      setNotice("AI suggestions are ready. Review the filters, then find accounts.");
    } catch (e) { setError(e instanceof Error ? e.message : "AI parsing failed."); }
    finally { setLoadingAi(false); }
  }
  function buildFilterParams() {
    const params = new URLSearchParams({
      team: filters.team,
      campaignType: filters.campaignType,
      lookbackDays: String(filters.lookbackDays),
    });
    filters.countries.forEach((value) => params.append("country", value));
    const allIndustryGroupsSelected = INDUSTRY_GROUPS.length > 0 && filters.industryGroups.length === INDUSTRY_GROUPS.length;
    const allIndividualIndustriesSelected = SALESFORCE_INDUSTRIES.length > 0 && filters.industries.length === SALESFORCE_INDUSTRIES.length;
    const groupedIndustries = filters.industryGroups.flatMap(
      (group) => INDUSTRIES_BY_GROUP[group as keyof typeof INDUSTRIES_BY_GROUP] ?? [],
    );
    const selectedIndustries = [...new Set([...filters.industries, ...groupedIndustries])];
    const allKnownIndustriesSelected = SALESFORCE_INDUSTRIES.every((industry) => selectedIndustries.includes(industry));
    if (!allIndustryGroupsSelected && !allIndividualIndustriesSelected && !allKnownIndustriesSelected) {
      selectedIndustries.forEach((value) => params.append("industry", value));
    }
    return params;
  }

  async function find() {
    setLoading(true);
    setError("");
    setNotice("");
    setResult(null);
    setAccountOverview(null);
    setSelected([]);
    setSelectedAccountIds([]);
    try {
      const params = buildFilterParams();
      const response = await fetch("/api/accounts/overview?" + params.toString());
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Salesforce Account search failed.");
      setAccountOverview(data as AccountOverviewResponse);
      setStage("accounts");
      setNotice("Matching Accounts loaded. Per-Account contact engagement is being calculated.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Account search failed.");
    } finally {
      setLoading(false);
    }
  }

  async function loadMoreAccounts() {
    if (!accountOverview?.nextCursor || loadingAccountMore) return;
    setLoadingAccountMore(true);
    setError("");
    try {
      const params = new URLSearchParams({
        cursor: accountOverview.nextCursor,
        lookbackDays: String(filters.lookbackDays),
        metricsJobId: accountOverview.metricsJobId,
      });
      const response = await fetch("/api/accounts/overview?" + params.toString());
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load more Accounts.");
      setAccountOverview((previous) => previous ? {
        ...previous,
        accounts: [...previous.accounts, ...data.accounts],
        nextCursor: data.nextCursor,
        metricsJobId: data.metricsJobId,
        metricsStatus: data.metricsStatus,
        metricsProcessed: data.metricsProcessed,
        metricsTotal: data.metricsTotal,
        metricsSummary: data.metricsSummary ?? previous.metricsSummary,
        metricsError: data.metricsError,

      } : data);
      setNotice(`Loaded another Account batch. ${Math.min(accountOverview.accounts.length + data.accounts.length, accountOverview.totalAccounts).toLocaleString()} of ${accountOverview.totalAccounts.toLocaleString()} Accounts shown.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Accounts.");
    } finally {
      setLoadingAccountMore(false);
    }
  }

  function toggleAccount(id: string) {
    const isAlreadySelected = selectedAccountIds.includes(id);
    if (!isAlreadySelected && selectedAccountIds.length >= 50) {
      setError("You can select up to 50 Accounts for one contact discovery batch.");
      return;
    }
    setSelectedAccountIds((previous) => previous.includes(id)
      ? previous.filter((value) => value !== id)
      : [...previous, id]);
    setError("");
  }

  function toggleVisibleAccounts(checked: boolean) {
    const visibleIds = visibleAccounts.map((account) => account.id);
    if (checked && new Set([...selectedAccountIds, ...visibleIds]).size > 50) {
      setError("You can select up to 50 Accounts for one contact discovery batch. Select fewer Accounts or deselect some first.");
      return;
    }
    setSelectedAccountIds((previous) => checked
      ? [...new Set([...previous, ...visibleIds])]
      : previous.filter((id) => !visibleIds.includes(id)));
    setError("");
  }

  async function nextToContacts() {
    if (!selectedAccountIds.length || loadingNext) return;
    setLoadingNext(true);
    setError("");
    setNotice("");
    setSelected([]);
    try {
      const params = new URLSearchParams({ lookbackDays: String(filters.lookbackDays) });
      selectedAccountIds.forEach((id) => params.append("accountId", id));
      const response = await fetch("/api/accounts?" + params.toString());
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load Contacts for selected Accounts.");
      const initialResult = data as SearchResponse;
      selectionTouchedRef.current = false;
      setEmailEligibility(null);
      setCallEligibility(null);
      setSavedCampaign(null);
      setCampaignSyncResult(null);
      setCampaignName("");
      setResult(initialResult);
      setStage("contacts");
      setTab("all");
      setSearch("");
      setSelected(initialResult.contacts.filter((contact) => !contact.engaged).slice(0, 10).map((contact) => contact.id));
      setNotice("Loaded Contacts. Automatically selecting the first 10 non-engaged Contacts in Salesforce name order.");
      void completeAutomaticSelection(initialResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open selected Accounts.");
    } finally {
      setLoadingNext(false);
    }
  }

  async function completeAutomaticSelection(initialResult: SearchResponse) {
    const runId = ++autoSelectionRunRef.current;
    let workingResult = initialResult;
    let defaultIds = workingResult.contacts.filter((contact) => !contact.engaged).slice(0, 10).map((contact) => contact.id);

    if (defaultIds.length >= 10 || !workingResult.nextCursor) {
      setSelected(defaultIds);
      setAutoSelecting(false);
      setNotice(`Automatically selected ${defaultIds.length} non-engaged Contacts.`);
      return;
    }

    setAutoSelecting(true);
    setNotice("Finding the first 10 non-engaged Contacts across the full matching audience...");
    try {
      while (defaultIds.length < 10 && workingResult.nextCursor && !selectionTouchedRef.current) {
        const params = new URLSearchParams({
          cursor: workingResult.nextCursor,
          lookbackDays: String(filters.lookbackDays),
        });
        const response = await fetch("/api/accounts?" + params.toString(), { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not scan the next Contact page for default selection.");
        if (runId !== autoSelectionRunRef.current) return;

        workingResult = mergeContactPages(workingResult, data as SearchResponse);
        defaultIds = workingResult.contacts.filter((contact) => !contact.engaged).slice(0, 10).map((contact) => contact.id);
        setResult((previous) => previous ? mergeContactPages(previous, data as SearchResponse) : workingResult);
        if (!selectionTouchedRef.current) setSelected(defaultIds);
      }

      if (!selectionTouchedRef.current && runId === autoSelectionRunRef.current) {
        setNotice(`Automatically selected ${defaultIds.length} non-engaged Contacts${defaultIds.length < 10 ? " (all available non-engaged Contacts)" : ""}.`);
      }
    } catch (e) {
      if (runId === autoSelectionRunRef.current) {
        setError(e instanceof Error ? e.message : "Automatic Contact selection could not be completed.");
      }
    } finally {
      if (runId === autoSelectionRunRef.current) setAutoSelecting(false);
    }
  }

  function backToAccounts() {
    autoSelectionRunRef.current += 1;
    setAutoSelecting(false);
    setResult(null);
    setSelected([]);
    setStage("accounts");
    setNotice("Select or change the Accounts for this audience.");
  }

  function updateAccountListFilter<K extends keyof AccountListFilters>(
    key: K,
    value: AccountListFilters[K],
  ) {
    setAccountListFilters((previous) => ({ ...previous, [key]: value }));
  }

  function clearAccountListFilters() {
    setAccountListFilters(initialAccountListFilters);
  }

  async function loadMore() {
    if (!result?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const params = new URLSearchParams({
        cursor: result.nextCursor,
        lookbackDays: String(filters.lookbackDays),
      });
      const response = await fetch("/api/accounts?" + params.toString());
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load the next contact page.");

      setResult((previous) => {
        if (!previous) return data as SearchResponse;

        const contactsById = new Map<string, Contact>();
        for (const contact of [...previous.contacts, ...data.contacts] as Contact[]) {
          contactsById.set(contact.id, contact);
        }
        const mergedContacts = [...contactsById.values()];
        const accountsById = new Map<string, Account>();

        for (const account of [...previous.accounts, ...data.accounts] as Account[]) {
          const existing = accountsById.get(account.id);
          if (!existing) {
            accountsById.set(account.id, { ...account, contacts: [...account.contacts] });
          } else {
            const accountContacts = new Map<string, Contact>();
            for (const contact of [...existing.contacts, ...account.contacts]) {
              accountContacts.set(contact.id, contact);
            }
            existing.contacts = [...accountContacts.values()];
          }
        }

        return {
          ...previous,
          accounts: [...accountsById.values()],
          contacts: mergedContacts,
          loadedCount: mergedContacts.length,
          nextCursor: data.nextCursor,
          warnings: [...new Set([...(previous.warnings ?? []), ...(data.warnings ?? [])])],
        };
      });
      setNotice(`Loaded additional contacts. ${Math.min(result.contacts.length + data.contacts.length, result.totalSize).toLocaleString()} of ${result.totalSize.toLocaleString()} loaded.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load more contacts.");
    } finally {
      setLoadingMore(false);
    }
  }
  function toggleContact(id: string) {
    const removing = selected.includes(id);
    if (!removing && selected.length >= MAX_CAMPAIGN_CONTACTS) {
      setNotice(`A personalized email batch is limited to ${MAX_CAMPAIGN_CONTACTS} Contacts. Remove one Contact before adding another.`);
      return;
    }
    selectionTouchedRef.current = true;
    setSavedCampaign(null);
    setCampaignSyncResult(null);
    setEmailEligibility(null);
    setCallEligibility(null);
    setSelected((prev) => prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]);
    setNotice("Manual selection updated. The automatic default selection will not overwrite your changes.");
  }

  async function checkChannelEligibility(channel: "email" | "call") {
    if (!selected.length || checkingChannel) return;
    setCheckingChannel(channel);
    setSavedCampaign(null);
    setCampaignSyncResult(null);
    setError("");
    if (channel === "email") setEmailEligibility(null);
    else setCallEligibility(null);
    try {
      const response = await fetch("/api/campaigns/eligibility", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel, contactIds: selected, lookbackDays: filters.lookbackDays }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not revalidate Contact eligibility.");
      const eligibility = data as EligibilityResponse;
      const eligibleIds = new Set(eligibility.eligibleIds);
      // Excluded Contacts are immediately unchecked in the controlled Contact table.
      setSelected((previous) => previous.filter((id) => eligibleIds.has(id)));
      if (channel === "email") {
        setEmailEligibility(eligibility);
        if (eligibility.excluded.length) setCallEligibility(null);
      } else {
        setCallEligibility(eligibility);
        if (eligibility.excluded.length) setEmailEligibility(null);
      }
      const channelLabel = channel === "email" ? "Email" : "Calling";
      setNotice(`${channelLabel} eligibility checked: ${eligibility.eligibleIds.length} eligible, ${eligibility.excluded.length} excluded. Excluded Contacts have been unchecked.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Eligibility validation failed.");
    } finally {
      setCheckingChannel(null);
    }
  }

  async function saveCampaign() {
    if (!campaignName.trim()) {
      setNotice("Enter a campaign name before saving.");
      return;
    }
    if (!campaignMetadata?.objectCreateable || !campaignDetails.type || !campaignDetails.status) {
      setNotice("Load Salesforce Campaign fields and select both Campaign Type and Status before saving.");
      return;
    }
    if (!selected.length || selected.length > MAX_CAMPAIGN_CONTACTS) {
      setNotice(`Select between 1 and ${MAX_CAMPAIGN_CONTACTS} Contacts for this batch.`);
      return;
    }
    const activeEligibility = campaignChannel === "EMAIL" ? emailEligibility : callEligibility;
    if (!activeEligibility?.verificationAvailable || activeEligibility.eligibleIds.length !== selected.length
      || activeEligibility.channel !== campaignChannel.toLowerCase()) {
      setNotice(campaignChannel === "CALL"
        ? "Run Check calling eligibility and confirm that every selected Contact has a verified MobilePhone number before saving."
        : "Run Check email eligibility again before saving this campaign.");
      return;
    }

    setSavingCampaign(true);
    setError("");
    setCampaignSyncResult(null);
    try {
      const response = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: campaignName.trim(),
          channel: campaignChannel,
          contactIds: selected,
          lookbackDays: filters.lookbackDays,
          campaignDetails: {
            type: campaignDetails.type,
            status: campaignDetails.status,
            isActive: campaignDetails.isActive,
            startDate: campaignDetails.startDate || undefined,
            endDate: campaignDetails.endDate || undefined,
            description: campaignDetails.description || undefined,
            parentId: campaignDetails.parentId || undefined,
            campaignMemberRecordTypeId: campaignDetails.campaignMemberRecordTypeId || undefined,
            currencyIsoCode: campaignDetails.currencyIsoCode || undefined,
            budgetedCost: campaignDetails.budgetedCost.trim() === "" ? undefined : Number(campaignDetails.budgetedCost),
            actualCost: campaignDetails.actualCost.trim() === "" ? undefined : Number(campaignDetails.actualCost),
            expectedResponse: campaignDetails.expectedResponse.trim() === "" ? undefined : Number(campaignDetails.expectedResponse),
            expectedRevenue: campaignDetails.expectedRevenue.trim() === "" ? undefined : Number(campaignDetails.expectedRevenue),
            numSent: campaignDetails.numSent.trim() === "" ? undefined : Number(campaignDetails.numSent),
          },
          filters: {
            team: filters.team,
            campaignType: filters.campaignType,
            countries: filters.countries,
            states: accountListFilters.states,
            timeZones: accountListFilters.timeZones,
            hqRegions: accountListFilters.hqRegions,
            industries: filters.industries,
            lookbackDays: filters.lookbackDays,
          },
        }),
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Campaign could not be saved.");
      setSavedCampaign(data.campaign as SavedCampaignInfo);
      setNotice(data.message || "Campaign saved. It is ready to sync to Salesforce.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Campaign could not be saved.");
    } finally {
      setSavingCampaign(false);
    }
  }

  async function syncSavedCampaign() {
    if (!savedCampaign || syncingCampaign) return;
    setSyncingCampaign(true);
    setError("");
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(savedCampaign.id)}/sync`, {
        method: "POST",
        cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Salesforce Campaign sync failed.");
      const result = data as CampaignSyncResult;
      setCampaignSyncResult(result);
      setSavedCampaign((previous) => previous ? {
        ...previous,
        salesforceCampaignId: result.salesforceCampaignId,
        salesforceSyncStatus: result.syncStatus,
      } : previous);
      setNotice(result.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Salesforce Campaign sync failed.");
    } finally {
      setSyncingCampaign(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/");
    router.refresh();
  }

  return <main className="app-shell">
    <aside className="sidebar">
      <a href="/dashboard" className="side-brand" aria-label="Campaign Manager home" title="Home"><span className="brand-mark small">CM</span><span>campaign<span className="brand-light">manager</span></span></a>
      <div className="workspace-label">WORKSPACE</div>
      <a className="nav-link active"><Search size={17} /> Discover contacts</a>
      <a className="nav-link" href="/campaigns"><Mail size={17} /> Email campaigns</a>
      <a className="nav-link" href="/calling-campaigns"><Phone size={17} /> Calling campaigns</a>
      <a className="nav-link" href="/reports"><BarChart3 size={17} /> Reports</a>
      <div className="sidebar-bottom">
        <div className="help-link"><CircleHelp size={16} /> Help & setup</div>
        <div className="user-chip"><div className="avatar">{username.slice(0, 1).toUpperCase()}</div><div className="user-meta"><strong>{username}</strong><small>Salesforce connected</small></div><button className="logout" onClick={logout} title="Sign out"><ArrowRight size={15} /></button></div>
      </div>
    </aside>
    <section className="main-area">
      <header className="topbar"><div><span className="breadcrumb">Workspace</span><span className="crumb-divider">/</span><strong>Discover contacts</strong></div><div className="top-user"><span className="connection-dot" /> Salesforce connected <span className="top-divider" /> <span className="sf-user">{salesforceUserId.slice(-5)}</span></div></header>
      <div className="content-wrap discover-content">
        <div className="page-heading"><div><p className="eyebrow">CAMPAIGN INTELLIGENCE</p><h1>Discover your next customers</h1><p className="subtitle">Find the right accounts and contacts, backed by real Salesforce engagement data.</p></div><div className="step-indicator" aria-label="Campaign setup progress"><span className={`step-item ${stage === "filters" ? "step-active" : ""}`}><b>01</b><small>Audience</small></span><span className="step-line" /><span className={`step-item ${stage === "accounts" ? "step-active" : ""}`}><b>02</b><small>Accounts</small></span><span className="step-line" /><span className={`step-item ${stage === "contacts" ? "step-active" : ""}`}><b>03</b><small>Contacts</small></span></div></div>

        {stage !== "contacts" && <section className="prompt-card">
          <div className="prompt-header"><div className="prompt-icon"><Sparkles size={18} /></div><div><h2>Describe your ideal audience</h2><p>Use everyday language. AI will suggest filters for you to review.</p></div><span className="ai-label">AI ASSISTED</span></div>
          <div className="prompt-entry"><textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. Digital team, AI campaign, target technology companies in the US and Europe..." rows={2} /><button className="ai-button" onClick={parsePrompt} disabled={loadingAi || !prompt.trim()}>{loadingAi ? <RefreshCw className="spin" size={16} /> : <Sparkles size={16} />}{loadingAi ? "Interpreting" : "Suggest filters"}</button></div>
          <div className="prompt-foot"><span>Try: <button onClick={() => setPrompt("Technology accounts in United States and United Kingdom, AI campaign, last 90 days")}>Technology in US & UK</button></span><span>Claude never generates Salesforce queries.</span></div>
        </section>}

        {stage !== "contacts" && <section className="filter-card">
          <div className="section-title"><div><div className="section-kicker"><Filter size={14} /> SEARCH CRITERIA</div><h2>Build your target audience</h2></div><button className="text-button" onClick={() => { setFilters(initialFilters); setAccountListFilters(initialAccountListFilters); setResult(null); setAccountOverview(null); setSelected([]); setSelectedAccountIds([]); setStage("filters"); }}>Reset filters</button></div>
          <div className="filter-group-heading"><span className="filter-group-number">01</span><div><strong>Campaign context</strong><small>Set the team, campaign focus and engagement window.</small></div></div>
          <div className="field-grid">
            <label className="field"><span>Sales team</span><input value={filters.team} onChange={(e) => setFilters({ ...filters, team: e.target.value })} placeholder="Any team" /></label>
            <label className="field"><span>Campaign type</span><input value={filters.campaignType} onChange={(e) => setFilters({ ...filters, campaignType: e.target.value })} placeholder="e.g. AI, Digital" /></label>
            <label className="field"><span>Engagement lookback</span><select value={filters.lookbackDays} onChange={(e) => setFilters({ ...filters, lookbackDays: Number(e.target.value) })}><option value={30}>Last 30 days</option><option value={60}>Last 60 days</option><option value={90}>Last 90 days</option><option value={180}>Last 180 days</option><option value={365}>Last 365 days</option></select><ChevronDown className="select-chevron" size={14} /></label>
          </div>
          <div className="filter-group-heading filter-group-heading-market"><span className="filter-group-number">02</span><div><strong>Market and industry</strong><small>Choose the geographies and industries you want to reach.</small></div></div>
          <div className="multi-grid">
            <div className="field">
              <MultiSelectDropdown
                id="countries"
                label="Country"
                options={countryOptions}
                selected={filters.countries}
                placeholder={countryOptionsLoading ? "Loading countries..." : "All countries"}
                open={openFilter === "countries"}
                onOpenChange={(open) => setOpenFilter(open ? "countries" : null)}
                onToggle={(value) => {
                  toggleValue("countries", value);
                  setAccountListFilters((previous) => ({ ...previous, states: [], timeZones: [], hqRegions: [] }));
                }}
              />
              {countryOptionsError && <small className="sub-field-label">{countryOptionsError}</small>}
            </div>
            <MultiSelectDropdown
              id="industry-groups"
              label="Industry groups"
              options={INDUSTRY_GROUPS}
              selected={filters.industryGroups}
              placeholder="All industry groups"
              open={openFilter === "industry-groups"}
              onOpenChange={(open) => setOpenFilter(open ? "industry-groups" : null)}
              onToggle={(value) => toggleValue("industryGroups", value)}
            />
            <MultiSelectDropdown
              id="industries"
              label="Individual industries"
              options={SALESFORCE_INDUSTRIES}
              selected={filters.industries}
              placeholder="All industries"
              open={openFilter === "industries"}
              onOpenChange={(open) => setOpenFilter(open ? "industries" : null)}
              onToggle={(value) => toggleValue("industries", value)}
            />
          </div>
          <div className="filter-actions"><p>Review your filters before querying Salesforce.</p><button className="primary-button" disabled={loading} onClick={find}>{loading ? <RefreshCw size={16} className="spin" /> : <Search size={16} />}{loading ? "Finding accounts..." : "Find accounts"}<ArrowRight size={16} /></button></div>
        </section>}

        {error && <div className="alert error"><X size={16} />{error}</div>}
        {notice && <div className="alert success"><Check size={16} />{notice}</div>}
        {accountOverview?.warnings?.map((warning) => <div className="alert warning" key={warning}><CircleHelp size={16} />{warning}</div>)}
        {result?.warnings?.map((warning) => <div className="alert warning" key={warning}><CircleHelp size={16} />{warning}</div>)}

        {stage === "accounts" && accountOverview && (
          <>
          <section className="metrics-grid account-overview-metrics">
            <Metric label="Accounts represented" value={accountOverview.totalAccounts} icon={<Building2 size={17} />} note="All matching Accounts" />
            <Metric label="Matching contacts" value={accountOverview.metricsTotal} icon={<Users size={17} />} note="Contacts across all matching Accounts" />
            <Metric label="Engaged contacts" value={accountOverview.metricsStatus === "completed" ? accountOverview.metricsSummary?.engaged ?? 0 : accountOverview.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Activity size={17} />} note={accountOverview.metricsStatus === "completed" ? "Across the full audience" : "Full-audience calculation"} />
            <Metric label="Not engaged" value={accountOverview.metricsStatus === "completed" ? accountOverview.metricsSummary?.notEngaged ?? 0 : accountOverview.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Users size={17} />} note={accountOverview.metricsStatus === "completed" ? "Across the full audience" : "Full-audience calculation"} />
            <Metric label="Email activity" value={accountOverview.metricsStatus === "completed" ? accountOverview.metricsSummary?.emailEngaged ?? 0 : accountOverview.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Mail size={17} />} note="Distinct Contacts with email activity" />
            <Metric label="Call activity" value={accountOverview.metricsStatus === "completed" ? accountOverview.metricsSummary?.callEngaged ?? 0 : accountOverview.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Phone size={17} />} note="Distinct Contacts with call activity" />
            <Metric label="Other tasks" value={accountOverview.metricsStatus === "completed" ? accountOverview.metricsSummary?.taskEngaged ?? 0 : accountOverview.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Check size={17} />} note="Distinct Contacts with other tasks" />
          </section>
          {accountOverview.metricsStatus === "queued" || accountOverview.metricsStatus === "running" ? (
            <section className="metrics-progress account-metrics-progress" aria-live="polite">
              <div className="metrics-progress-heading">
                <span><strong>Calculating engagement across all matching Accounts</strong><small>{accountOverview.metricsProcessed.toLocaleString()} of {accountOverview.metricsTotal.toLocaleString()} Contacts processed</small></span>
                <b>{Math.floor(accountOverview.metricsTotal ? accountOverview.metricsProcessed / accountOverview.metricsTotal * 100 : 0)}%</b>
              </div>
              <div className="metrics-progress-track"><i style={{ width: `${Math.floor(accountOverview.metricsTotal ? accountOverview.metricsProcessed / accountOverview.metricsTotal * 100 : 0)}%` }} /></div>
            </section>
          ) : null}
          <section className="results-card account-selection-card">
            <div className="results-heading">
              <div>
                <div className="section-kicker"><Building2 size={14} /> STEP 02 · MATCHING ACCOUNTS</div>
                <h2>Select the Accounts for your campaign</h2>
                <p>{accountOverview.totalAccounts.toLocaleString()} matching Accounts · {accountOverview.accounts.length.toLocaleString()} loaded · {visibleAccounts.length.toLocaleString()} shown after filters</p>
              </div>
              <div className="account-overview-total">
                <strong>{selectedAccountIds.length.toLocaleString()}</strong>
                <small>selected</small>
              </div>
            </div>

            {accountOverview.metricsStatus === "failed" && (
              <div className="alert error"><X size={16} />Could not calculate Account engagement totals: {accountOverview.metricsError || "Unknown error"}. Account selection is available, but counts are incomplete. Refresh the Account search to retry.</div>
            )}

            <div className="account-filter-panel">
              <div className="account-filter-heading">
                <div><strong><Filter size={13} /> Filter and sort Accounts</strong><small>{visibleAccounts.length.toLocaleString()} of {accountOverview.accounts.length.toLocaleString()} loaded Accounts match these filters</small></div>
                <button className="text-button" type="button" onClick={clearAccountListFilters}>Clear filters</button>
              </div>
              <div className="account-filter-grid">
                <label className="account-filter-field account-search-field">
                  <span>Account name</span>
                  <div className="account-filter-input-icon"><Search size={13} /><input value={accountListFilters.search} onChange={(event) => updateAccountListFilter("search", event.target.value)} placeholder="Search account, industry, country, timezone or HQ region" /></div>
                </label>
                <MultiSelectDropdown
                  id="account-states"
                  label="State"
                  className="account-state-field"
                  options={stateOptions}
                  selected={accountListFilters.states}
                  placeholder={countryOptionsLoading ? "Loading states..." : "All states"}
                  open={openFilter === "account-states"}
                  onOpenChange={(open) => setOpenFilter(open ? "account-states" : null)}
                  onToggle={(value) => setAccountListFilters((previous) => ({
                    ...previous,
                    states: previous.states.includes(value) ? previous.states.filter((item) => item !== value) : [...previous.states, value],
                  }))}
                />
                <MultiSelectDropdown
                  id="account-time-zones"
                  label="Time zone"
                  className="account-time-zone-field"
                  options={timeZoneOptions}
                  selected={accountListFilters.timeZones}
                  placeholder={countryOptionsLoading ? "Loading time zones..." : "All time zones"}
                  open={openFilter === "account-time-zones"}
                  onOpenChange={(open) => setOpenFilter(open ? "account-time-zones" : null)}
                  onToggle={(value) => setAccountListFilters((previous) => ({
                    ...previous,
                    timeZones: previous.timeZones.includes(value) ? previous.timeZones.filter((item) => item !== value) : [...previous.timeZones, value],
                  }))}
                />
                <MultiSelectDropdown
                  id="account-hq-regions"
                  label="Account HQ region"
                  className="account-hq-region-field"
                  options={hqRegionOptions}
                  selected={accountListFilters.hqRegions}
                  placeholder={countryOptionsLoading ? "Loading HQ regions..." : "All HQ regions"}
                  open={openFilter === "account-hq-regions"}
                  onOpenChange={(open) => setOpenFilter(open ? "account-hq-regions" : null)}
                  onToggle={(value) => setAccountListFilters((previous) => ({
                    ...previous,
                    hqRegions: previous.hqRegions.includes(value) ? previous.hqRegions.filter((item) => item !== value) : [...previous.hqRegions, value],
                  }))}
                />
                <label className="account-filter-field account-sort-field">
                  <span><ArrowUpDown size={12} /> SORT ORDER</span>
                  <select value={accountListFilters.sortBy} onChange={(event) => updateAccountListFilter("sortBy", event.target.value as AccountListFilters["sortBy"])}>
                    <option value="name">Account name (A–Z)</option>
                    <option value="contacts-desc">Most contacts · highest first</option>
                    <option value="contacts-asc">Fewest contacts · lowest first</option>
                    <option value="engaged-desc">Most engaged contacts · highest first</option>
                    <option value="engaged-asc">Fewest engaged contacts · lowest first</option>
                    <option value="not-engaged-desc">Most non-engaged contacts · highest first</option>
                    <option value="not-engaged-asc">Fewest non-engaged contacts · lowest first</option>
                  </select>
                </label>
                <div className="account-range-filters-left">
                  <div className="account-range-filter account-range-total">
                    <span>Total contacts</span>
                    <input type="number" min="0" placeholder="Min" value={accountListFilters.minContacts} onChange={(event) => updateAccountListFilter("minContacts", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                    <input type="number" min="0" placeholder="Max" value={accountListFilters.maxContacts} onChange={(event) => updateAccountListFilter("maxContacts", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                  </div>
                  <div className="account-range-filter account-range-engaged">
                    <span>Engaged contacts</span>
                    <input type="number" min="0" placeholder="Min" value={accountListFilters.minEngaged} onChange={(event) => updateAccountListFilter("minEngaged", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                    <input type="number" min="0" placeholder="Max" value={accountListFilters.maxEngaged} onChange={(event) => updateAccountListFilter("maxEngaged", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                  </div>
                  <div className="account-range-filter account-range-not-engaged">
                    <span>Not engaged contacts</span>
                    <input type="number" min="0" placeholder="Min" value={accountListFilters.minNotEngaged} onChange={(event) => updateAccountListFilter("minNotEngaged", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                    <input type="number" min="0" placeholder="Max" value={accountListFilters.maxNotEngaged} onChange={(event) => updateAccountListFilter("maxNotEngaged", event.target.value)} disabled={accountOverview.metricsStatus !== "completed"} />
                  </div>
                </div>
              </div>
              {accountOverview.metricsStatus !== "completed" && <small className="account-filter-hint">Contact-count filters become available after the full engagement calculation finishes.</small>}
            </div>

            <div className="table-wrap">
              <table className="account-selection-table">
                <thead><tr>
                  <th><input type="checkbox" aria-label="Select all displayed Accounts" checked={visibleAccounts.length > 0 && visibleAccounts.every((account) => selectedAccountIds.includes(account.id))} onChange={(event) => toggleVisibleAccounts(event.target.checked)} /></th>
                  <th>ACCOUNT</th><th>INDUSTRY</th><th>COUNTRY / STATE</th><th>TIME ZONE</th><th>HQ REGION</th><th>TOTAL CONTACTS</th><th>ENGAGED</th><th>NOT ENGAGED</th>
                </tr></thead>
                <tbody>
                  {visibleAccounts.map((account) => (
                    <tr key={account.id} className={selectedAccountIds.includes(account.id) ? "account-row-selected" : ""}>
                      <td><input type="checkbox" checked={selectedAccountIds.includes(account.id)} onChange={() => toggleAccount(account.id)} aria-label={`Select ${account.name}`} /></td>
                      <td><strong className="account-name">{account.name || "Unnamed Account"}</strong></td>
                      <td><span className="table-text">{account.industry || "—"}</span></td>
                      <td><span className="table-text">{[account.region, account.state].filter(Boolean).join(", ") || "—"}</span></td>
                      <td><span className="table-text">{account.timeZone || "—"}</span></td>
                      <td><span className="table-text">{account.hqRegion || "—"}</span></td>
                      <td><strong className="account-count">{account.totalContacts === null ? (accountOverview.metricsStatus === "failed" ? "—" : "Calculating…") : account.totalContacts.toLocaleString()}</strong></td>
                      <td><span className="account-engaged-count">{account.engagedContacts === null ? (accountOverview.metricsStatus === "failed" ? "—" : "Calculating…") : account.engagedContacts.toLocaleString()}</span></td>
                      <td><span className="account-not-engaged-count">{account.notEngagedContacts === null ? (accountOverview.metricsStatus === "failed" ? "—" : "Calculating…") : account.notEngagedContacts.toLocaleString()}</span></td>
                    </tr>
                  ))}
                  {!visibleAccounts.length && <tr><td colSpan={9} className="empty-state">No Accounts match the current filters. Try clearing one or more filters.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="account-selection-footer">
              <span>{visibleAccounts.length} shown · {selectedAccountIds.length} selected · Selection is retained when filters change.</span>
              <div className="account-selection-actions">
                {accountOverview.nextCursor && <button className="load-more-button" type="button" onClick={loadMoreAccounts} disabled={loadingAccountMore || accountOverview.metricsStatus === "queued" || accountOverview.metricsStatus === "running"}>
                  {loadingAccountMore ? <RefreshCw size={14} className="spin" /> : <ArrowRight size={14} />}
                  {loadingAccountMore ? "Loading..." : accountOverview.metricsStatus === "queued" || accountOverview.metricsStatus === "running" ? "Calculating current Accounts..." : "Load 100 more Accounts"}
                </button>}
                <button className="primary-button" type="button" onClick={nextToContacts} disabled={!selectedAccountIds.length || loadingNext || accountOverview.metricsStatus !== "completed"}>
                  {loadingNext ? <RefreshCw size={15} className="spin" /> : <Users size={15} />}
                  {loadingNext ? "Loading contacts..." : accountOverview.metricsStatus !== "completed" ? "Calculating Account metrics..." : `Next · ${selectedAccountIds.length} Accounts`}
                  <ArrowRight size={15} />
                </button>
              </div>
            </div>
          </section>
          </>
        )}

        {stage === "contacts" && result && <>
          <section className="metrics-grid">
            <Metric label="Selected accounts" value={result.totalAccounts} icon={<Building2 size={17} />} note="Accounts included in this audience" />
            <Metric label="Matching contacts" value={result.totalSize} icon={<Users size={17} />} note="Full Salesforce audience" />
            <Metric label="Engaged contacts" value={result.metricsStatus === "completed" ? result.summary.engaged : result.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Activity size={17} />} note={result.metricsStatus === "completed" ? "Across all matching contacts" : result.metricsStatus === "failed" ? "Analytics calculation failed" : "Full-audience calculation"} />
            <Metric label="Not engaged" value={result.metricsStatus === "completed" ? result.summary.notEngaged : result.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Users size={17} />} note={result.metricsStatus === "completed" ? "Across all matching contacts" : result.metricsStatus === "failed" ? "Analytics calculation failed" : "Full-audience calculation"} />
            <Metric label="Email activity" value={result.metricsStatus === "completed" ? result.summary.emailEngaged : result.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Mail size={17} />} note={result.metricsStatus === "completed" ? "Distinct Contacts with email activity" : result.metricsStatus === "failed" ? "Analytics calculation failed" : "Full-audience calculation"} />
            <Metric label="Call activity" value={result.metricsStatus === "completed" ? result.summary.callEngaged : result.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Phone size={17} />} note={result.metricsStatus === "completed" ? "Distinct Contacts with call activity" : result.metricsStatus === "failed" ? "Analytics calculation failed" : "Full-audience calculation"} />
            <Metric label="Other tasks" value={result.metricsStatus === "completed" ? result.summary.taskEngaged : result.metricsStatus === "failed" ? "Unavailable" : "Calculating…"} icon={<Check size={17} />} note={result.metricsStatus === "completed" ? "Distinct Contacts with other tasks" : result.metricsStatus === "failed" ? "Analytics calculation failed" : "Full-audience calculation"} />
          </section>
          {result.metricsStatus === "queued" || result.metricsStatus === "running" ? (
            <section className="metrics-progress" aria-live="polite">
              <div className="metrics-progress-heading">
                <span><strong>Calculating engagement across the full audience</strong><small>{result.metricsProcessed.toLocaleString()} of {result.metricsTotal.toLocaleString()} Contacts processed</small></span>
                <b>{Math.floor(result.metricsTotal ? result.metricsProcessed / result.metricsTotal * 100 : 0)}%</b>
              </div>
              <div className="metrics-progress-track"><i style={{ width: `${Math.floor(result.metricsTotal ? result.metricsProcessed / result.metricsTotal * 100 : 0)}%` }} /></div>
            </section>
          ) : null}
          {result.metricsStatus === "failed" && (
            <div className="alert error"><X size={16} />Full-audience engagement calculation failed: {result.metricsError || "Unknown error"}. The KPI cards are not showing partial-page counts as final totals. Run Find accounts again after resolving the issue.</div>
          )}
          <section className="selection-action-panel">
            <div className="selection-action-heading">
              <div>
                <div className="section-kicker"><Users size={14} /> STEP 03 · CONTACT SELECTION</div>
                <h2>Review your contact audience</h2>
                <p className="selection-heading-summary">
                  <strong>{selected.length.toLocaleString()}</strong> Contacts selected
                  <span className="selection-heading-divider">·</span>
                  {autoSelecting
                    ? "Finding the first 10 non-engaged Contacts across Salesforce pages…"
                    : "The first 10 non-engaged Contacts are selected by default. Adjust the selection in the list below."}
                </p>
              </div>
              <span className="selection-manual-badge">Manual selection enabled</span>
            </div>
            <div className="eligibility-policy-note">
              <span className="eligibility-policy-icon"><Activity size={15} /></span>
              <span><strong>Eligibility rules</strong> exclude Contacts with logged email, call or other task activity within the last {filters.lookbackDays} days. Calling also requires a Salesforce MobilePhone number and Do Not Call = false.</span>
            </div>
            <div className="selection-summary-grid">
              <div className="selection-summary-item selected-summary">
                <div className="selection-summary-top">
                  <span className="selection-summary-icon"><Users size={15} /></span>
                  <small>Selected contacts</small>
                </div>
                <strong>{selected.length.toLocaleString()}</strong>
                <span>Ready for channel eligibility checks</span>
              </div>
              <div className="selection-summary-item email-summary">
                <div className="selection-summary-top">
                  <span className="selection-summary-icon"><Mail size={15} /></span>
                  <small>Email eligible</small>
                </div>
                <strong>{emailEligibility ? emailEligibility.eligibleIds.length.toLocaleString() : "—"}</strong>
                <span>{emailEligibility ? `${emailEligibility.excluded.length.toLocaleString()} excluded from email` : "Run the email eligibility check below"}</span>
              </div>
              <div className="selection-summary-item calling-summary">
                <div className="selection-summary-top">
                  <span className="selection-summary-icon"><Phone size={15} /></span>
                  <small>Calling eligible</small>
                </div>
                <strong>{callEligibility ? callEligibility.eligibleIds.length.toLocaleString() : "—"}</strong>
                <span>{callEligibility ? `${callEligibility.excluded.length.toLocaleString()} excluded from calling` : "Run the calling eligibility check below"}</span>
              </div>
            </div>
          </section>
          <section className="results-card">
            <div className="results-heading"><div><div className="section-kicker"><Building2 size={14} /> SALESFORCE RESULTS</div><h2>Contacts in selected Accounts</h2><p>{selectedAccountIds.length} selected Accounts · {result.contacts.length.toLocaleString()} of {result.totalSize.toLocaleString()} matching Contacts loaded</p></div><div className="result-tools">
              <div className="result-primary-actions">
                <button className="change-accounts-button" type="button" onClick={backToAccounts}>← Change Accounts</button>
                <button className="selection-check-button email-check" type="button" onClick={() => checkChannelEligibility("email")} disabled={!selected.length || checkingChannel !== null || autoSelecting}>
                  <Mail size={15} /> {checkingChannel === "email" ? "Checking email..." : "Check email eligibility"}
                </button>
                <button className="selection-check-button call-check" type="button" onClick={() => checkChannelEligibility("call")} disabled={!selected.length || checkingChannel !== null || autoSelecting}>
                  <Phone size={15} /> {checkingChannel === "call" ? "Checking calling..." : "Check calling eligibility (MobilePhone)"}
                </button>
              </div>
              <div className="result-secondary-tools">
                <div className="search-box"><Search size={15} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search contacts..." /></div>
                <button className="icon-button" onClick={nextToContacts} title="Refresh selected Account contacts"><RefreshCw size={16} /></button>
              </div>
            </div></div>
            {(emailEligibility || callEligibility) && (
              <div className="results-eligibility-stack" aria-live="polite">
                {emailEligibility && (
                  <div className={emailEligibility.verificationAvailable ? "eligibility-result" : "eligibility-result blocked"}>
                    <strong>Email check: {emailEligibility.eligibleIds.length} eligible · {emailEligibility.excluded.length} excluded</strong>
                    {!emailEligibility.verificationAvailable && <span>{emailEligibility.message || "Email eligibility could not be verified."}</span>}
                    {emailEligibility.excluded.slice(0, 5).map((item) => (
                      <span key={item.id}><strong>{item.name || "Unnamed Contact"}</strong>: {item.reasons.join(" ")}</span>
                    ))}
                    {emailEligibility.excluded.length > 5 && <span>And {emailEligibility.excluded.length - 5} more excluded Contacts.</span>}
                  </div>
                )}
                {callEligibility && (
                  <div className={callEligibility.verificationAvailable ? "eligibility-result" : "eligibility-result blocked"}>
                    <strong>Calling check: {callEligibility.eligibleIds.length} eligible · {callEligibility.excluded.length} excluded</strong>
                    {!callEligibility.verificationAvailable && <span>{callEligibility.message || "Calling eligibility could not be verified."}</span>}
                    {callEligibility.excluded.slice(0, 5).map((item) => (
                      <span key={item.id}><strong>{item.name || "Unnamed Contact"}</strong>: {item.reasons.join(" ")}</span>
                    ))}
                    {callEligibility.excluded.length > 5 && <span>And {callEligibility.excluded.length - 5} more excluded Contacts.</span>}
                  </div>
                )}
              </div>
            )}
            <div className="tabs">{[["all","All contacts"],["not","Not engaged"],["email","Email activity"],["call","Call activity"],["task","Other tasks"],["email-eligible","Email eligible"],["call-eligible","Call eligible"]].map(([id,label]) => <button key={id} className={tab === id ? "tab active-tab" : "tab"} onClick={() => setTab(id)}>{label}</button>)}</div>
            <div className="exclusion-note"><span>Excluded from email in loaded contacts: <b>{result.summary.excludedFromEmail}</b></span><span>Excluded from calling in loaded contacts: <b>{result.summary.excludedFromCalling}</b></span><span className="lookback-note">Activity window: {filters.lookbackDays} days</span></div>
            <div className="table-wrap"><table><thead><tr><th><input type="checkbox" aria-label="Select visible contacts (maximum 50)" checked={visibleContacts.length > 0 && visibleContacts.every(c => selected.includes(c.id))} onChange={(e) => {
              selectionTouchedRef.current = true;
              setSavedCampaign(null);
              setCampaignSyncResult(null);
              setEmailEligibility(null);
              setCallEligibility(null);
              if (e.target.checked) {
                const alreadySelected = new Set(selected);
                const additions = visibleContacts.filter((contact) => !alreadySelected.has(contact.id));
                const allowed = additions.slice(0, Math.max(0, MAX_CAMPAIGN_CONTACTS - selected.length));
                setSelected([...selected, ...allowed.map((contact) => contact.id)]);
                setNotice(additions.length > allowed.length
                  ? `Selected ${allowed.length} additional Contacts. A personalized email batch is limited to ${MAX_CAMPAIGN_CONTACTS}.`
                  : "Selected the visible Contacts.");
              } else {
                setSelected(selected.filter((id) => !visibleContacts.some((contact) => contact.id === id)));
                setNotice("Deselected the visible Contacts.");
              }
            }} /></th><th>CONTACT</th><th>ACCOUNT</th><th>EMAIL</th><th>MOBILE PHONE</th><th>ENGAGEMENT</th><th>EMAIL / CALL</th></tr></thead><tbody>
              {visibleContacts.map((contact) => {
                const account = result.accounts.find((a) => a.id === contact.accountId);
                return <tr key={contact.id}><td><input type="checkbox" checked={selected.includes(contact.id)} disabled={!selected.includes(contact.id) && selected.length >= MAX_CAMPAIGN_CONTACTS} onChange={() => toggleContact(contact.id)} /></td><td><div className="contact-cell"><div className="contact-avatar">{(contact.firstName || contact.name || "?").slice(0,1)}</div><div><strong>{contact.name || "Unnamed contact"}</strong><small>{contact.title || "—"}</small></div></div></td><td><span className="account-name">{account?.name ?? "—"}</span><small className="industry-label">{account?.industry || ""}</small></td><td><span className="table-text">{contact.email || "—"}</span>{contact.hasOptedOutOfEmail && <span className="mini-warning">Opted out</span>}</td><td><span className="table-text">{contact.mobilePhone || "—"}</span>{!contact.mobilePhone && <span className="mini-warning">No mobile</span>}{contact.doNotCall && <span className="mini-warning">Do not call</span>}</td><td><Engagement contact={contact} /></td><td><span className={contact.engagement.emailEngaged ? "activity-state yes" : "activity-state"}><Mail size={12} />{contact.engagement.emailEngaged ? "Email" : "—"}</span><span className={contact.engagement.callEngaged ? "activity-state yes" : "activity-state"}><Phone size={12} />{contact.engagement.callEngaged ? "Call" : "—"}</span></td></tr>;
              })}
              {!visibleContacts.length && <tr><td colSpan={7} className="empty-state">No contacts match this view. Try another filter.</td></tr>}
            </tbody></table></div>
            <div className="table-footer">
              <span>{visibleContacts.length} contacts shown · {selected.length} / {MAX_CAMPAIGN_CONTACTS} selected for this batch</span>
              <span>Salesforce records remain permission-scoped to your login.</span>
              {result.nextCursor && <button className="load-more-button" type="button" onClick={loadMore} disabled={loadingMore || autoSelecting}>
                {loadingMore || autoSelecting ? <RefreshCw size={14} className="spin" /> : <ArrowRight size={14} />}
                {autoSelecting ? "Finding default contacts..." : loadingMore ? "Loading..." : `Load 100 more · ${Math.max(0, result.totalSize - result.contacts.length).toLocaleString()} remaining`}
              </button>}
            </div>
          </section>
        <div className="campaign-save-card">
              <div className="campaign-save-heading">
                <div>
                  <div className="section-kicker"><Building2 size={14} /> STEP 04 · SAVE CAMPAIGN</div>
                  <h3>Save your {campaignChannel === "CALL" ? "calling" : "email"} campaign</h3>
                  <p>{campaignChannel === "CALL"
                    ? "Only Contacts with Salesforce MobilePhone, Do Not Call = false, and no recent engagement can be saved. Maximum " + MAX_CAMPAIGN_CONTACTS + " Contacts per batch."
                    : "Each personalized email batch is limited to " + MAX_CAMPAIGN_CONTACTS + " eligible Contacts."}</p>
                </div>
                <span className="campaign-batch-count">{selected.length} / {MAX_CAMPAIGN_CONTACTS}</span>
              </div>
              <div className="campaign-channel-toggle" role="group" aria-label="Campaign channel">
                <button type="button" className={campaignChannel === "EMAIL" ? "active" : ""} onClick={() => setCampaignChannel("EMAIL")} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}>
                  <Mail size={14} /> Email campaign
                </button>
                <button type="button" className={campaignChannel === "CALL" ? "active" : ""} onClick={() => setCampaignChannel("CALL")} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}>
                  <Phone size={14} /> Calling campaign
                </button>
              </div>
              {campaignMetadataLoading && <div className="campaign-save-help">Loading Campaign fields and picklist values from Salesforce...</div>}
              {campaignMetadataError && <div className="campaign-metadata-error">{campaignMetadataError}</div>}
              {campaignMetadata && !campaignMetadata.objectCreateable && (
                <div className="campaign-metadata-error">Your Salesforce user does not have permission to create Campaign records.</div>
              )}
              <div className="campaign-details-grid">
                <label className="field campaign-name-field">
                  <span>Campaign Name *</span>
                  <input
                    value={campaignName}
                    onChange={(event) => { setCampaignName(event.target.value); setSavedCampaign(null); setCampaignSyncResult(null); }}
                    maxLength={80}
                    placeholder="e.g. Testing purpose"
                    disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}
                  />
                  <small>This exact name will appear in Salesforce. No internal prefix will be added.</small>
                </label>
                <label className="field">
                  <span>Type *</span>
                  <select
                    value={campaignDetails.type}
                    onChange={(event) => setCampaignDetails((previous) => ({ ...previous, type: event.target.value }))}
                    disabled={!campaignMetadata?.fields.Type?.available || Boolean(savedCampaign) || savingCampaign || syncingCampaign}
                  >
                    <option value="">Select Campaign Type</option>
                    {(campaignMetadata?.fields.Type?.picklistValues ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className="field">
                  <span>Status *</span>
                  <select
                    value={campaignDetails.status}
                    onChange={(event) => setCampaignDetails((previous) => ({ ...previous, status: event.target.value }))}
                    disabled={!campaignMetadata?.fields.Status?.available || Boolean(savedCampaign) || savingCampaign || syncingCampaign}
                  >
                    <option value="">Select Campaign Status</option>
                    {(campaignMetadata?.fields.Status?.picklistValues ?? []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className="campaign-active-field">
                  <input
                    type="checkbox"
                    checked={campaignDetails.isActive}
                    onChange={(event) => setCampaignDetails((previous) => ({ ...previous, isActive: event.target.checked }))}
                    disabled={!campaignMetadata?.fields.IsActive?.available || Boolean(savedCampaign) || savingCampaign || syncingCampaign}
                  />
                  <span><strong>Active</strong><small>Campaign is active in Salesforce</small></span>
                </label>
                <div className="campaign-owner-field locked">
                  <span>Campaign Owner</span>
                  <strong>{campaignMetadata?.campaignOwner || username}</strong>
                  <small><Check size={11} /> Assigned to the logged-in Salesforce user</small>
                </div>
                {campaignMetadata?.fields.StartDate?.available && (
                  <label className="field">
                    <span>Start Date</span>
                    <input type="date" value={campaignDetails.startDate} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, startDate: event.target.value }))} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} />
                  </label>
                )}
                {campaignMetadata?.fields.EndDate?.available && (
                  <label className="field">
                    <span>End Date</span>
                    <input type="date" value={campaignDetails.endDate} min={campaignDetails.startDate || undefined} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, endDate: event.target.value }))} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} />
                  </label>
                )}
                {campaignMetadata?.fields.ParentId?.available && (
                  <label className="field">
                    <span>Parent Campaign</span>
                    <select value={campaignDetails.parentId} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, parentId: event.target.value }))} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}>
                      <option value="">No parent campaign</option>
                      {campaignMetadata.parentCampaigns.map((parent) => <option key={parent.id} value={parent.id}>{parent.name}</option>)}
                    </select>
                  </label>
                )}
                {campaignMetadata?.fields.CampaignMemberRecordTypeId?.available && campaignMetadata.campaignMemberRecordTypes.length > 0 && (
                  <label className="field">
                    <span>Campaign Member Type</span>
                    <select value={campaignDetails.campaignMemberRecordTypeId} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, campaignMemberRecordTypeId: event.target.value }))} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}>
                      <option value="">Use default Campaign Member Type</option>
                      {campaignMetadata.campaignMemberRecordTypes.map((recordType) => <option key={recordType.id} value={recordType.id}>{recordType.name}</option>)}
                    </select>
                  </label>
                )}
                {campaignMetadata?.fields.CurrencyIsoCode?.available && campaignMetadata.fields.CurrencyIsoCode.picklistValues.length > 0 && (
                  <label className="field">
                    <span>Campaign Currency</span>
                    <select value={campaignDetails.currencyIsoCode} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, currencyIsoCode: event.target.value }))} disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign}>
                      <option value="">Use Salesforce default currency</option>
                      {campaignMetadata.fields.CurrencyIsoCode.picklistValues.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </label>
                )}
                {campaignMetadata?.fields.Description?.available && (
                  <label className="field campaign-description-field">
                    <span>Description</span>
                    <textarea rows={3} maxLength={32000} value={campaignDetails.description} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, description: event.target.value }))} placeholder="Describe the purpose and audience of this campaign..." disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} />
                  </label>
                )}
              </div>
              {(campaignMetadata?.fields.NumberSent?.available || campaignMetadata?.fields.BudgetedCost?.available || campaignMetadata?.fields.ActualCost?.available || campaignMetadata?.fields.ExpectedResponse?.available || campaignMetadata?.fields.ExpectedRevenue?.available) && (
                <div className="campaign-planning-section">
                  <div className="campaign-planning-heading"><strong>Planning</strong><span>Optional forecast and budget details</span></div>
                  <div className="campaign-planning-grid">
                    {campaignMetadata?.fields.NumberSent?.available && (
                      <label className="field"><span>Num Sent in Campaign</span><input type="number" min="0" step="1" value={campaignDetails.numSent} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, numSent: event.target.value }))} placeholder="0" disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} /></label>
                    )}
                    {campaignMetadata?.fields.BudgetedCost?.available && (
                      <label className="field"><span>Budgeted Cost in Campaign</span><input type="number" min="0" step="0.01" value={campaignDetails.budgetedCost} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, budgetedCost: event.target.value }))} placeholder="0.00" disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} /></label>
                    )}
                    {campaignMetadata?.fields.ActualCost?.available && (
                      <label className="field"><span>Actual Cost in Campaign</span><input type="number" min="0" step="0.01" value={campaignDetails.actualCost} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, actualCost: event.target.value }))} placeholder="0.00" disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} /></label>
                    )}
                    {campaignMetadata?.fields.ExpectedResponse?.available && (
                      <label className="field"><span>Expected Response (%)</span><input type="number" min="0" max="100" step="0.01" value={campaignDetails.expectedResponse} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, expectedResponse: event.target.value }))} placeholder="0.00" disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} /></label>
                    )}
                    {campaignMetadata?.fields.ExpectedRevenue?.available && (
                      <label className="field"><span>Expected Revenue in Campaign</span><input type="number" min="0" step="0.01" value={campaignDetails.expectedRevenue} onChange={(event) => setCampaignDetails((previous) => ({ ...previous, expectedRevenue: event.target.value }))} placeholder="0.00" disabled={Boolean(savedCampaign) || savingCampaign || syncingCampaign} /></label>
                    )}
                  </div>
                </div>
              )}
              <div className="campaign-save-actions">
                {!savedCampaign && (() => {
                  const activeEligibility = campaignChannel === "EMAIL" ? emailEligibility : callEligibility;
                  return !activeEligibility?.verificationAvailable
                    ? <small className="campaign-save-help">{campaignChannel === "CALL"
                      ? "Run Check calling eligibility. Contacts must have Salesforce MobilePhone and Do Not Call must be explicitly false."
                      : "Run Check email eligibility and confirm that all selected Contacts pass before saving."}</small>
                    : null;
                })()}
                {!savedCampaign ? (
                  <button
                    className="primary-button campaign-save-button"
                    type="button"
                    onClick={saveCampaign}
                    disabled={savingCampaign || syncingCampaign || campaignMetadataLoading || !campaignMetadata?.objectCreateable || !campaignName.trim() || !campaignDetails.type || !campaignDetails.status || selected.length === 0 || selected.length > MAX_CAMPAIGN_CONTACTS || !(campaignChannel === "EMAIL" ? emailEligibility?.verificationAvailable && emailEligibility.eligibleIds.length === selected.length : callEligibility?.verificationAvailable && callEligibility.eligibleIds.length === selected.length)}
                  >
                    {savingCampaign ? <RefreshCw size={15} className="spin" /> : <Check size={15} />}
                    {savingCampaign ? "Saving campaign..." : "Save campaign"}
                  </button>
                ) : (
                  <button
                    className="primary-button campaign-save-button"
                    type="button"
                    onClick={syncSavedCampaign}
                    disabled={syncingCampaign || savedCampaign.salesforceSyncStatus === "IN_PROGRESS"}
                  >
                    {syncingCampaign ? <RefreshCw size={15} className="spin" /> : <ArrowRight size={15} />}
                    {syncingCampaign ? "Syncing to Salesforce..." : savedCampaign.salesforceSyncStatus === "COMPLETED" ? "Sync again" : "Sync to Salesforce"}
                  </button>
                )}
              </div>
              {savedCampaign && (
                <>
                  <div className="campaign-saved-state">
                    <div>
                      <strong>{savedCampaign.name}</strong>
                      <small>{savedCampaign.contactCount} Contacts saved · Campaign ID {savedCampaign.id}</small>
                    </div>
                    <span className={savedCampaign.salesforceSyncStatus === "COMPLETED" ? "campaign-sync-badge synced" : "campaign-sync-badge"}>
                      {savedCampaign.salesforceSyncStatus.replaceAll("_", " ")}
                    </span>
                  </div>
                  <div className="campaign-saved-actions">
                    {savedCampaign.channel === "EMAIL" ? (
                      <>
                        <a className="secondary-button campaign-open-email" href={"/campaigns?compose=" + encodeURIComponent(savedCampaign.id)}>
                          <Mail size={14} /> Compose & send email
                        </a>
                        <span>Each Contact receives an individual personalized message.</span>
                      </>
                    ) : (
                      <>
                        <a className="secondary-button campaign-open-email" href={"/calling-campaigns"}>
                          <Phone size={14} /> Open calling campaigns
                        </a>
                        <span>Saved with verified Salesforce MobilePhone numbers. Sync to Salesforce before dialing.</span>
                      </>
                    )}
                  </div>
                </>
              )}
              {campaignSyncResult && (
                <div className={campaignSyncResult.failedCount ? "campaign-sync-result partial" : "campaign-sync-result"}>
                  <strong>{campaignSyncResult.message}</strong>
                  <span>{campaignSyncResult.syncedCount} Contacts synced · {campaignSyncResult.failedCount} failed · {campaignSyncResult.alreadyPresentCount} already existed in Salesforce</span>
                  <span>{campaignSyncResult.syncedAccountCount} of {campaignSyncResult.selectedAccountCount} Accounts added · {campaignSyncResult.alreadyPresentAccountCount} already existed</span>
                  {campaignSyncResult.accountSyncError && <small className="campaign-sync-account-warning">{campaignSyncResult.accountSyncError}</small>}
                  <small>Salesforce Campaign ID: {campaignSyncResult.salesforceCampaignId}</small>
                </div>
              )}
            </div>
        </>}
        <footer className="page-footer"><span>Campaign Manager · Discovery workspace</span><span>Salesforce permissions respected · Tokens encrypted at rest</span></footer>
      </div>
    </section>
  </main>;
}

function Metric({ label, value, icon, note }: { label: string; value: number | string; icon: React.ReactNode; note: string }) {
  const displayValue = typeof value === "number" ? value.toLocaleString() : value;
  return <div className="metric-card"><div className="metric-top"><span>{label}</span><i>{icon}</i></div><strong>{displayValue}</strong><small>{note}</small></div>;
}
function Engagement({ contact }: { contact: Contact }) {
  if (!contact.engaged) return <span className="status-badge neutral">Not engaged</span>;
  const latest = [contact.engagement.lastEmailAt, contact.engagement.lastCallAt, contact.engagement.lastTaskAt].filter(Boolean).sort().reverse()[0];
  return <span className="status-badge engaged"><span /> Engaged <small>{latest ? new Date(latest).toLocaleDateString() : ""}</small></span>;
}

type MultiSelectDropdownProps = {
  id: string;
  label: string;
  className?: string;
  options: readonly string[];
  selected: string[];
  placeholder: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: (value: string) => void;
};

function MultiSelectDropdown({
  id, label, className, options, selected, placeholder, open, onOpenChange, onToggle,
}: MultiSelectDropdownProps) {
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        onOpenChange(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onOpenChange(false);
    }

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onOpenChange]);

  const filteredOptions = options.filter((option) =>
    option.toLowerCase().includes(query.trim().toLowerCase())
  );
  const selectedFilteredCount = filteredOptions.filter((option) => selected.includes(option)).length;
  const allFilteredSelected = filteredOptions.length > 0 && selectedFilteredCount === filteredOptions.length;
  const someFilteredSelected = selectedFilteredCount > 0;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredSelected && !allFilteredSelected;
    }
  }, [someFilteredSelected, allFilteredSelected]);

  function toggleAllFiltered(checked: boolean) {
    filteredOptions.forEach((option) => {
      const isSelected = selected.includes(option);
      if (checked && !isSelected) onToggle(option);
      if (!checked && isSelected) onToggle(option);
    });
  }

  const allOptionsSelected = options.length > 0 && selected.length === options.length;
  const summary = allOptionsSelected
    ? placeholder
    : selected.length === 0
      ? placeholder
      : selected.length === 1
        ? selected[0]
        : `${selected.length} selected`;

  return (
    <div className={["multi-field", className].filter(Boolean).join(" ")}>
      <span>{label}</span>
      <div ref={rootRef} className={open ? "multi-select-dropdown open" : "multi-select-dropdown"}>
        <button
          className="multi-select-trigger"
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-menu`}
          onClick={() => onOpenChange(!open)}
        >
          <span className={selected.length ? "dropdown-summary selected" : "dropdown-summary"}>{summary}</span>
          <ChevronDown size={15} />
        </button>
        {open && (
          <div className="multi-select-menu" id={`${id}-menu`}>
            <input
              className="multi-select-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Search ${label.toLowerCase()}...`}
            />
            <label className="multi-select-select-all">
              <input
                className="multi-select-native-checkbox"
                ref={selectAllRef}
                type="checkbox"
                checked={allFilteredSelected}
                disabled={filteredOptions.length === 0}
                onChange={(event) => toggleAllFiltered(event.target.checked)}
              />
              <span className={allFilteredSelected ? "multi-select-checkbox checked" : someFilteredSelected ? "multi-select-checkbox partial" : "multi-select-checkbox"} aria-hidden="true">
                {allFilteredSelected ? <Check size={10} strokeWidth={3} /> : someFilteredSelected ? <span className="multi-select-checkbox-dash" /> : null}
              </span>
              <span>Select all shown</span>
              <small>{selectedFilteredCount}/{filteredOptions.length}</small>
            </label>
            <div className="multi-select-options">
              {filteredOptions.map((option) => (
                <label className="multi-select-option" key={option}>
                  <input
                    className="multi-select-native-checkbox"
                    type="checkbox"
                    checked={selected.includes(option)}
                    onChange={() => onToggle(option)}
                  />
                  <span className={selected.includes(option) ? "multi-select-checkbox checked" : "multi-select-checkbox"} aria-hidden="true">
                    {selected.includes(option) && <Check size={10} strokeWidth={3} />}
                  </span>
                  <span>{option}</span>
                </label>
              ))}
              {!filteredOptions.length && <div className="dropdown-empty">No matches found</div>}
            </div>
            {selected.length > 0 && (
              <button
                className="dropdown-clear"
                type="button"
                onClick={() => selected.forEach(onToggle)}
              >
                Clear selection
              </button>
            )}
          </div>
        )}
      </div>
      <small className="dropdown-hint">
        {selected.length === 0 || allOptionsSelected
          ? "No filter applied"
          : selected.length === 1
            ? "1 selected"
            : `${selected.length} selected`}
      </small>
    </div>
  );
}
