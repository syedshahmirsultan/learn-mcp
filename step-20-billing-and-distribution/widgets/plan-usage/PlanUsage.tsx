import { KpiCard, KpiRow, Part } from "../parts";
import { count } from "../shared/format";
import { useWidget } from "../shared/use-widget";

// What get_my_plan returns (src/tools/get-my-plan.ts).
interface Plan {
  plan_name: string;
  month: string;
  resets_on: string;
  usage: { kind: string; used: number; limit: number }[];
  ends_on: string | null;
  payment_failed: boolean;
}

const TITLES: Record<string, string> = { toolCalls: "Tool calls", reportYears: "Report years", importedRows: "Imported rows" };
// The server's dates are days in UTC, so they are shown as UTC: never a day off.
const day = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });
const month = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "long", year: "numeric" });

/**
 * The company's plan and what it used this month. Only that: no price, no
 * button and no link to pay. Paying happens on Stripe's page, outside the chat.
 */
export function PlanUsage() {
  const { result, toolError, error } = useWidget<unknown, Plan>("PlanUsage");
  if (error || toolError || !result) {
    return <Part kind="kpi" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the plan…" />;
  }
  return (
    <Part kind="kpi" title="Your company's plan" period={month.format(new Date(result.month))} badge={result.plan_name} note={`Everything starts from zero on ${day.format(new Date(result.resets_on))} (UTC).`}>
      <KpiRow>
        {result.usage.map(({ kind, used, limit }) => (
          <KpiCard key={kind} title={TITLES[kind] ?? kind} value={used} progress={used / limit} note={used >= limit ? `All ${count.format(limit)} used` : `of ${count.format(limit)}, ${count.format(limit - used)} left`} />
        ))}
      </KpiRow>
      {result.ends_on && <p className="w-muted">This plan was cancelled. It ends on {day.format(new Date(result.ends_on))}, and then the company is on Free.</p>}
      {result.payment_failed && <p className="w-error">The last payment failed. An admin should check the company's card.</p>}
    </Part>
  );
}
