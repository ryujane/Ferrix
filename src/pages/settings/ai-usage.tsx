import { computed, signal, Text, token, View } from "nsh";
import { Button, DataTable, type DataTableColumn } from "nsh/base";
import { Grid, Line, Plot, PlotAxis } from "nsh/base/plot";
import { Hint } from "../../components/form-controls";
import { Tooltip } from "../../components/tooltip";
import type { AiProvider, AiStats, AiUsagePoint } from "../../data/ai/contract";
import { fonts } from "../../fonts";
import { Heading, tr } from "./ai-controls";

const metrics = [
  "messages",
  "inputTokens",
  "outputTokens",
  "cacheTokens",
] as const;
type Metric = (typeof metrics)[number];
const colors = {
  messages: "steel",
  inputTokens: "success",
  outputTokens: "code-string",
  cacheTokens: "type-set",
} as const;
const intervals = {
  today: "hourly",
  last7: "daily",
  last30: "daily",
  month: "daily",
  total: "monthly",
};

function counts(rows: AiStats[], points: AiUsagePoint[]) {
  let requests = 0, input = 0, output = 0, cache = 0;
  let known = true;
  for (const row of rows) {
    requests += row.requests;
    if (!row.usage) {
      known = false;
      continue;
    }
    input += row.usage.inputTokens;
    output += row.usage.outputTokens;
    cache += row.usage.cachedTokens + row.usage.cacheWriteTokens;
  }
  let messages = 0, tracked = 0;
  for (const point of points) {
    messages += point.messages;
    tracked += point.requests;
  }
  // Older versions kept aggregate daily usage but only the latest day per model.
  if (tracked > requests) {
    input = output = cache = 0;
    known = true;
    for (const p of points) {
      if (p.inputTokens == null || p.outputTokens == null || p.cacheTokens == null) {
        known = false;
        break;
      }
      input += p.inputTokens;
      output += p.outputTokens;
      cache += p.cacheTokens;
    }
  }
  return {
    messages: tracked ? messages : null,
    inputTokens: known ? input : null,
    outputTokens: known ? output : null,
    cacheTokens: known ? cache : null,
    partial: tracked < requests,
    partialModels: tracked > requests,
  };
}

type Sample = { label: string; values: Pick<AiUsagePoint, Metric> };
const idle = { messages: 0, inputTokens: 0, outputTokens: 0, cacheTokens: 0 };

function series(points: AiUsagePoint[], days: number) {
  const data: Sample[] = [];
  const peaks: Partial<Record<Metric, number>> = {};
  // SQLite already chose the local date. Use UTC calendar arithmetic on that
  // date so DST and the JS runtime's time zone cannot move a label by a day.
  if (days && points.length) {
    const first = points[0];
    const start = Date.parse(`${first.bucket}T00:00:00Z`);
    for (let ago = days - 1; ago >= 0; ago--) {
      const date = new Date(start + (first.daysAgo! - ago) * 86_400_000);
      const label = date.toISOString().slice(5, 10).replace("-", "/");
      data.push({ label, values: idle });
    }
  }
  let previous: number | undefined;
  for (const point of points) {
    for (const key of metrics) {
      const value = point[key];
      if (value != null) peaks[key] = Math.max(peaks[key] ?? 0, value);
    }
    if (days) {
      data[days - 1 - point.daysAgo!].values = point;
      continue;
    }
    const { period, bucket } = point;
    const index = period === "total"
      ? Number(bucket.slice(0, 4)) * 12 + Number(bucket.slice(5)) - 1
      : Number(bucket.slice(-2));
    for (let i = previous == null ? index : previous + 1; i <= index; i++) {
      const label = period === "total"
        ? `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`
        : period === "month"
          ? `${bucket.slice(5, 7)}/${String(i).padStart(2, "0")}`
          : `${String(i).padStart(2, "0")}:00`;
      data.push({ label, values: i === index ? point : idle });
    }
    previous = index;
  }
  return { data, peaks };
}

function format(value: number | null) {
  if (value == null) return tr("unknown");
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

const numericColumns = [
  ["requests", 78],
  ["estimate", 104],
  ["inputTokens", 90],
  ["outputTokens", 90],
  ["cachedTokens", 96],
  ["cacheWriteTokens", 96],
  ["reasoningTokens", 90],
] as const;

export function ModelUsageTable(props: { rows: AiStats[]; providers: AiProvider[] }) {
  const providers = computed(() => new Map(props.providers.map((p) => [p.id, p.name])));
  const columns = computed<DataTableColumn[]>(() => [
    {
      key: "model",
      title: tr("modelId"),
      fixed: "left",
      width: 166,
      minWidth: 104,
      maxWidth: 320,
      grow: 1,
    },
    ...numericColumns.map(([key, width]) => ({
      key,
      title: tr(key),
      width,
      minWidth: width,
      align: "end" as const,
    })),
  ]);
  const data = computed(() => props.rows.map((row) => ({
    model: row.model,
    provider: providers().get(row.providerId) ?? row.providerId,
    requests: format(row.requests),
    estimate: row.cost == null ? tr("unknown") : `$${row.cost.toFixed(6)}`,
    inputTokens: format(row.usage?.inputTokens ?? null),
    outputTokens: format(row.usage?.outputTokens ?? null),
    cachedTokens: format(row.usage?.cachedTokens ?? null),
    cacheWriteTokens: format(row.usage?.cacheWriteTokens ?? null),
    reasoningTokens: format(row.usage?.reasoningTokens ?? null),
  })));
  return (
    <View class="rounded-md overflow-hidden border border-border bg-panel">
      <DataTable
        testID="ai-usage-table"
        accessibilityLabel={tr("modelBreakdown")}
        columns={columns()}
        data={data()}
        rowHeight={46}
        headerHeight={32}
        rowSelectable={false}
        columnSelectable={false}
        movableColumns={false}
        fontFamily={fonts.mono}
        fontSize={token("text-size-11")}
        stripe
        class="min-w-0"
        style={{ height: 32 + 46 * Math.min(8, props.rows.length) }}
        classes={{
          root: "border-0 bg-panel",
          header: "bg-chrome border-b border-border",
          headerCell: "px-2 font-sans text-(--text-size-11) font-semibold text-muted-foreground",
          cell: "p-0 border-b border-border/50",
          row: "bg-panel",
          rowOdd: "bg-workspace",
        }}
        renderCell={(cell) => {
          if (cell.key === "model") {
            const provider = computed(() => data()[cell.row]?.provider);
            return (
              <View
                class="flex-1 min-w-0 h-full justify-center px-2 gap-0.5"
                testID={`ai-usage-model-${cell.row}`}
                tooltip={<Tooltip align="start" label={`${cell.text} · ${provider()}`} />}
              >
                <Text class="text-(--text-size-12) text-foreground font-semibold" style={{ numberOfLines: 1 }}>
                  {cell.text}
                </Text>
                <Text class="text-(--text-size-11) text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {provider()}
                </Text>
              </View>
            );
          }
          return (
            <View class="flex-1 min-w-0 h-full justify-center px-2" tooltip={<Tooltip label={cell.text} />}>
              <Text
                testID={`ai-usage-${cell.key}-${cell.row}`}
                class={`font-mono text-right text-(--text-size-11) ${cell.text === tr("unknown") ? "text-faint" : "text-foreground"}`}
                style={{ numberOfLines: 1 }}
              >
                {cell.text}
              </Text>
            </View>
          );
        }}
      />
    </View>
  );
}

export function UsageOverview(props: {
  rows: AiStats[];
  points: AiUsagePoint[];
  days: number;
}) {
  const selected = signal<readonly Metric[]>(metrics);
  const compact = signal(false);
  const totals = computed(() => counts(props.rows, props.points));
  const chart = computed(() => series(props.points, props.days));
  const lines = computed(() =>
    selected().filter((key) => chart().peaks[key] != null),
  );
  const axes = computed(() => {
    const peaks = chart().peaks;
    const messages = lines().includes("messages");
    let tokenMax: number | undefined;
    for (const key of lines()) {
      if (key !== "messages") tokenMax = Math.max(tokenMax ?? 1, peaks[key]!);
    }
    const messageMax = peaks.messages ?? 0;
    return {
      tokens: tokenMax != null,
      left: tokenMax ?? Math.max(1, messageMax),
      // Leave headroom so simultaneous peaks don't obscure each other.
      right: tokenMax != null && messages ? messageMax + Math.max(1, Math.ceil(messageMax / 8)) : null,
    };
  });
  const hover = signal<number | null>(null);
  const hovered = computed(() =>
    hover() == null ? undefined : chart().data[hover()!],
  );
  return (
    <View
      class="gap-2"
      onLayout={({ bounds }) => compact.set(bounds.size.width < 560)}
    >
      <View class="flex-row flex-wrap gap-1 rounded-md bg-chrome p-1">
        {metrics.map((key) => (
          <Button
            testID={`ai-usage-${key}`}
            selected={selected().includes(key)}
            disabled={selected().length === 1 && selected()[0] === key}
            accessibilityLabel={`${tr(key)} ${format(totals()[key])}`}
            onPress={() => {
              hover.set(null);
              const active = selected();
              selected.set(
                active.includes(key)
                  ? active.filter((k) => k !== key)
                  : metrics.filter((k) => k === key || active.includes(k)),
              );
            }}
            style={{ minWidth: compact() ? "46%" : "22%" }}
            class={`flex-1 gap-1 items-start rounded px-3 py-2 focus:ring-1 focus:ring-ring ${selected().includes(key) ? "bg-selected hover:bg-accent" : "hover:bg-accent opacity-60"}`}
          >
            <View class="flex-row gap-1.5 items-center">
              <View
                class="w-2.5 h-2.5 rounded-full border"
                style={{
                  borderColor: token(colors[key]),
                  backgroundColor: selected().includes(key) ? token(colors[key]) : "transparent",
                }}
              />
              <Text class="text-(--text-size-12) text-muted-foreground">
                {tr(key)}
              </Text>
            </View>
            <Text class="text-(--text-size-16) font-mono font-semibold text-foreground">
              {format(totals()[key])}
            </Text>
          </Button>
        ))}
      </View>
      <Hint>{tr("usageHint")}</Hint>
      <If when={totals().partial}>
        <Hint>{tr("partialTrend")}</Hint>
      </If>
      <If when={totals().partialModels}>
        <Hint>{tr("partialModels")}</Hint>
      </If>
      <If when={props.points.length > 0}>
        <View class="gap-2 rounded-md border border-border bg-panel p-3">
          <View class="flex-row items-center justify-between">
            <Heading text={tr("usageTrend")} />
            <Text class="text-(--text-size-12) text-muted-foreground">
              {props.days ? `${chart().data[0].label} – ${chart().data.at(-1)!.label} · ` : ""}
              {tr(intervals[props.points[0].period])}
            </Text>
          </View>
          <If when={lines().length > 0} else={<Hint>{tr("unknown")}</Hint>}>
            <View class="flex-row items-center justify-between">
              <Text class="text-(--text-size-10) text-muted-foreground">
                {axes().tokens ? tr("tokenUnit") : tr("messages")}
              </Text>
              <If when={axes().right != null}>
                <Text class="text-(--text-size-10) text-steel">
                  {tr("messages")}
                </Text>
              </If>
            </View>
            <Plot
              testID="ai-usage-plot"
              class={`h-44 min-w-0 ml-12 mb-5 mt-1 focus:ring-1 focus:ring-ring ${axes().right != null ? "mr-10" : "mr-1"}`}
              data={chart().data}
              xScale={{ type: "point" }}
              yScale={{ type: "linear", domain: [0, axes().left] }}
              y2Scale={axes().right == null ? null : {
                type: "linear", domain: [0, axes().right!],
              }}
              accessibilityLabel={`${tr("usageTrend")} · ${lines().map(tr).join(" · ")}`}
              onHoverChange={(event) => hover.set(event.index)}
              crossLineClass="w-px bg-border-strong"
              tooltipPlacement="pointer"
              tooltipContent={hovered() && (
                <View testID="ai-usage-tooltip" class="gap-1 rounded border border-border bg-popover p-2">
                  <Text class="text-(--text-size-11) font-mono text-popover-foreground">
                    {hovered()!.label}
                  </Text>
                  {selected().map((key) => (
                    <View class="flex-row items-center gap-2">
                      <View class="w-2 h-2 rounded-full" style={{ backgroundColor: token(colors[key]) }} />
                      <Text class="text-(--text-size-11) text-popover-foreground">{tr(key)}</Text>
                      <View class="flex-1" />
                      <Text class="text-(--text-size-11) font-mono text-popover-foreground">
                        {format(hovered()!.values[key])}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            >
              <Grid ticks={4} class="stroke-border/60 stroke-1" />
              <Each of={lines()} key={(key) => key}>
                {(metric) => {
                  const key = metric();
                  return (
                    <Line
                      y={(sample: Sample) => sample.values[key] ?? NaN}
                      scale={key === "messages" && axes().right != null ? "y2" : "y"}
                      curve="linear"
                      style={{
                        stroke: token(colors[key]),
                        strokeWidth: 2,
                        strokeDasharray: key === "messages" && axes().right != null ? "6 4" : undefined,
                      }}
                      dot={chart().data.length <= 31}
                      dotClass="w-1.5 h-1.5 rounded-full"
                      dotStyle={{ backgroundColor: token(colors[key]) }}
                      hoverDotClass="w-2 h-2 rounded-full border border-panel"
                      hoverDotStyle={{ backgroundColor: token(colors[key]) }}
                    />
                  );
                }}
              </Each>
              <PlotAxis
                placement="left"
                ticks={4}
                format={(v) => {
                  if (!Number.isInteger(v)) return "";
                  if (v >= 1e6) return `${v / 1e6}M`;
                  return v >= 1e3 ? `${v / 1e3}k` : String(v);
                }}
                labelClass="text-(--text-size-10) font-mono text-muted-foreground pr-2"
              />
              <If when={axes().right != null}>
                <PlotAxis
                  placement="right"
                  scale="y2"
                  ticks={4}
                  format={(v) => Number.isInteger(v) ? String(v) : ""}
                  labelClass="text-(--text-size-10) font-mono text-steel pl-2"
                />
              </If>
              <PlotAxis
                placement="bottom"
                ticks={compact() ? 4 : 7}
                format={(i) => chart().data[i]?.label ?? ""}
                labelClass="text-(--text-size-10) font-mono text-muted-foreground pt-1"
              />
            </Plot>
          </If>
        </View>
      </If>
    </View>
  );
}
