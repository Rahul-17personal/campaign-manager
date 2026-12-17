import { NextRequest, NextResponse } from "next/server";
import { apiUser } from "@/lib/auth/api-user";
import { getAudienceMetricsJob } from "@/lib/salesforce/audience-metrics";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await apiUser(request, "accounts-metrics");
  if (auth.response || !auth.user) return auth.response;

  const jobId = request.nextUrl.searchParams.get("jobId") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
    return NextResponse.json({ error: "A valid metrics job ID is required." }, { status: 400 });
  }

  const job = getAudienceMetricsJob(jobId, auth.user.id);
  if (!job) {
    return NextResponse.json(
      { error: "Metrics job not found or expired. Run Find accounts again." },
      { status: 404 },
    );
  }

  return NextResponse.json(job, {
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
