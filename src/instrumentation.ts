export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startCampaignCadenceRunner } = await import("./lib/campaigns/cadence-runner");
  startCampaignCadenceRunner();
}
