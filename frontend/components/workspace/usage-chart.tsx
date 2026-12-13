"use client";

import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";

export function UsageChart({ data }: { data: { label: string; count: number }[] }) {
  return <div className="usage-chart" role="img" aria-label={"Usage chart. " + data.map((point) => point.label + ": " + point.count).join(", ")}>
    <ResponsiveContainer width="100%" height={225} minWidth={0}><AreaChart data={data} margin={{ left: -23, right: 15, top: 12 }}>
      <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 3"/>
      <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={11} tick={{ fill: "var(--muted)" }} minTickGap={12}/>
      <YAxis tickLine={false} axisLine={false} fontSize={11} allowDecimals={false} tick={{ fill: "var(--muted)" }}/>
      <Tooltip contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 10 }} labelStyle={{ color: "var(--text)" }}/>
      <Area type="monotone" dataKey="count" name="Count" stroke="var(--accent)" fill="var(--accent-soft)" strokeWidth={2.4} isAnimationActive={false}/>
    </AreaChart></ResponsiveContainer>
  </div>;
}
