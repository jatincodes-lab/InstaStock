export function upgradePlanFromQuery(search: string) {
  const plan = new URLSearchParams(search).get("plan");
  return plan === "starter" || plan === "business" ? plan : null;
}
