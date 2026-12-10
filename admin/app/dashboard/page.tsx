"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchDashboard,
  fetchSmsAnalytics,
  fetchCallAnalytics,
  fetchInstantlyAnalytics,
  fetchDbEmailAnalytics,
  fetchMqlOutreachAnalytics,
  type DashboardData,
  type SmsAnalyticsData,
  type CallAnalyticsData,
  type InstantlyAnalyticsData,
  type DbEmailAnalyticsData,
  type MqlOutreachAnalyticsData,
} from "@/lib/api";
import { StatsCard } from "@/components/stats-card";

// ── Simple CSS bar chart (no external deps) ───────────────────────────────────

interface BarDatum {
  label: string;
  value: number;
  color?: string;
}

function MiniBar({ datum, max }: { datum: BarDatum; max: number }) {
  const pct = max > 0 ? Math.max((datum.value / max) * 100, datum.value > 0 ? 2 : 0) : 0;
  return (
    <div className="flex flex-col items-center flex-1 min-w-0 group" style={{ height: "100%" }}>
      <div className="flex-1 flex items-end w-full px-px">
        <div
          className={`w-full rounded-t transition-all ${datum.color ?? "bg-blue-500 hover:bg-blue-600"} cursor-default`}
          style={{ height: `${pct}%`, minHeight: datum.value > 0 ? "3px" : "0" }}
          title={`${datum.label}: ${datum.value}`}
        />
      </div>
      <span className="text-[8px] text-gray-400 mt-1 truncate w-full text-center leading-none">
        {datum.label.length > 5 ? datum.label.slice(-5) : datum.label}
      </span>
    </div>
  );
}

function BarChart({ data, height = 120 }: { data: BarDatum[]; height?: number }) {
  if (!data.length) {
    return (
      <div className="flex items-center justify-center text-gray-300 text-sm" style={{ height }}>
        No data
      </div>
    );
  }
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="flex items-end gap-0.5 w-full" style={{ height }}>
      {data.map((d, i) => (
        <MiniBar key={i} datum={d} max={max} />
      ))}
    </div>
  );
}

// ── Metric card ───────────────────────────────────────────────────────────────

function MetricCard({
  label,
  value,
  sub,
  accent,
}: {
  label: string;
  value: number | string;
  sub?: string;
  accent?: string;
}) {
  const accentMap: Record<string, string> = {
    blue:   "border-l-blue-500",
    green:  "border-l-green-500",
    purple: "border-l-purple-500",
    orange: "border-l-orange-500",
    red:    "border-l-red-400",
    gray:   "border-l-gray-400",
    teal:   "border-l-teal-500",
  };
  return (
    <div className={`bg-white rounded-xl border border-gray-100 border-l-4 shadow-sm p-4 ${accentMap[accent ?? "blue"]}`}>
      <p className="text-xs text-gray-500 font-medium leading-tight">{label}</p>
      <p className="text-2xl font-bold text-gray-900 mt-1">{value}</p>
      {sub && <p className="text-xs text-gray-400 mt-0.5">{sub}</p>}
    </div>
  );
}

// ── Campaign type selector ────────────────────────────────────────────────────

const CAMPAIGN_TYPES = [
  { key: "mql",          label: "All MQL",         active: true },
  { key: "mql_new",      label: "New MQL Leads",   active: true },
  { key: "mql_existing", label: "Old MQL Leads",   active: true },
  { key: "cold",         label: "Cold Campaigns",  active: true },
] as const;

type CampaignType = typeof CAMPAIGN_TYPES[number]["key"];

function CampaignTypeSelector({
  value,
  onChange,
}: {
  value: CampaignType;
  onChange: (v: CampaignType) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-gray-500 font-medium shrink-0">Campaign:</span>
      <div className="flex gap-1 bg-gray-100 rounded-lg p-0.5">
        {CAMPAIGN_TYPES.map((ct) => (
          <button
            key={ct.key}
            onClick={() => onChange(ct.key)}
            disabled={!ct.active}
            title={ct.active ? undefined : "Coming soon"}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
              value === ct.key
                ? "bg-white text-gray-900 shadow-sm"
                : ct.active
                ? "text-gray-500 hover:text-gray-700"
                : "text-gray-300 cursor-not-allowed"
            }`}
          >
            {ct.label}
            {!ct.active && (
              <span className="ml-1 text-[9px] bg-gray-200 text-gray-400 px-1 py-0.5 rounded">Soon</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

// ── MQL Outreach Stats panel ──────────────────────────────────────────────────

function MqlOutreachStatsPanel({
  data,
  channel,
}: {
  data: MqlOutreachAnalyticsData;
  channel: "sms" | "calls";
}) {
  const daily = (data.daily_data ?? []).slice(-30);

  const chartData: BarDatum[] = daily.map((d) => ({
    label: d.date ?? "",
    value: channel === "sms" ? Number(d.sms_sent) || 0 : Number(d.calls_sent) || 0,
    color: channel === "sms" ? "bg-indigo-500 hover:bg-indigo-600" : "bg-cyan-500 hover:bg-cyan-600",
  }));

  const totalSent   = channel === "sms" ? data.sms_sent   : data.calls_sent;
  const totalFailed = channel === "sms" ? data.sms_failed : data.calls_failed;
  const totalNoAnswer = channel === "calls" ? data.calls_no_answer : null;

  return (
    <div className="mt-8">
      <div className="flex items-center gap-3 mb-5">
        <div className="h-px flex-1 bg-gray-200" />
        <div className="flex items-center gap-2 px-3 py-1.5 bg-indigo-50 border border-indigo-200 rounded-full">
          <span className="text-xs font-bold text-indigo-700">MQL Outreach Stats</span>
          <span className="text-[10px] text-indigo-400">from mql_outreach_logs</span>
        </div>
        <div className="h-px flex-1 bg-gray-200" />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mb-5">
        <MetricCard label={channel === "sms" ? "SMS Sent"   : "Calls Sent"}   value={totalSent}   accent="blue"  />
        <MetricCard label={channel === "sms" ? "SMS Failed" : "Calls Failed"} value={totalFailed} accent="red"   />
        {totalNoAnswer !== null && (
          <MetricCard label="No Answer" value={totalNoAnswer} accent="gray" />
        )}
      </div>

      {chartData.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-gray-800">
                Daily {channel === "sms" ? "SMS" : "Calls"} Sent — MQL Outreach
              </h3>
              <p className="text-xs text-gray-400">Last {Math.min(chartData.length, 30)} days</p>
            </div>
            <div className="flex items-center gap-1.5">
              <span className={`w-3 h-3 rounded inline-block ${channel === "sms" ? "bg-indigo-500" : "bg-cyan-500"}`} />
              <span className="text-xs text-gray-500">{channel === "sms" ? "SMS sent" : "Calls sent"}</span>
            </div>
          </div>
          <BarChart data={chartData} height={130} />
        </div>
      )}
    </div>
  );
}

// ── SMS analytics panel ───────────────────────────────────────────────────────

function SmsAnalyticsPanel({ data }: { data: SmsAnalyticsData }) {
  const daily = (data.daily_data ?? []).slice(-30);
  const chartData: BarDatum[] = daily.map((d) => ({
    label: d.date ?? "",
    value: Number(d.sent) || 0,
    color: "bg-purple-500 hover:bg-purple-600",
  }));

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3">
        <MetricCard label="Total Sent"        value={data.total_messages_sent}          accent="purple" />
        <MetricCard label="Replies Received"  value={data.total_replies}                accent="blue"   />
        <MetricCard label="Appointments"      value={data.total_appointments_booked}    accent="green"  />
        <MetricCard label="Interested"        value={data.total_interested}             accent="orange" />
        <MetricCard label="Bad Contact Info"  value={data.total_incorrect_contact_info} accent="red"    />
      </div>

      {chartData.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-gray-800">Daily SMS Sent</h3>
              <p className="text-xs text-gray-400">Last {Math.min(chartData.length, 30)} days</p>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-purple-500 inline-block" />
              <span className="text-xs text-gray-500">Messages sent</span>
            </div>
          </div>
          <BarChart data={chartData} height={130} />
        </div>
      )}

      {data.total_messages_sent > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <h3 className="text-sm font-semibold text-gray-800 mb-4">Engagement Breakdown</h3>
          <div className="space-y-3">
            {[
              { label: "Reply Rate",   value: data.total_replies,                max: data.total_messages_sent, color: "bg-blue-500"   },
              { label: "Interested",   value: data.total_interested,             max: data.total_messages_sent, color: "bg-green-500"  },
              { label: "Appointments", value: data.total_appointments_booked,    max: data.total_messages_sent, color: "bg-orange-500" },
              { label: "Bad Contact",  value: data.total_incorrect_contact_info, max: data.total_messages_sent, color: "bg-red-400"    },
            ].map((row) => {
              const pct = row.max > 0 ? Math.round((Number(row.value) / row.max) * 100) : 0;
              return (
                <div key={row.label}>
                  <div className="flex justify-between text-xs text-gray-600 mb-1">
                    <span>{row.label}</span>
                    <span className="font-semibold">{row.value} ({pct}%)</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2">
                    <div className={`h-2 rounded-full ${row.color} transition-all`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Call analytics panel ──────────────────────────────────────────────────────

function CallAnalyticsPanel({ data }: { data: CallAnalyticsData }) {
  const daily = (data.daily_data ?? []).slice(-30);
  const chartData: BarDatum[] = daily.map((d) => ({
    label: d.date ?? "",
    value: Number(d.calls_sent) || 0,
    color: "bg-blue-500 hover:bg-blue-600",
  }));
  const pickupRate = data.total_calls_sent > 0
    ? Math.round((data.total_calls_picked_up / data.total_calls_sent) * 100)
    : 0;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
        <MetricCard label="Total Calls Sent"   value={data.total_calls_sent}          accent="blue"   />
        <MetricCard label="Picked Up"          value={data.total_calls_picked_up}     sub={`${pickupRate}% pickup rate`} accent="green" />
        <MetricCard label="Appointments"       value={data.total_appointments_booked} accent="orange" />
        <MetricCard label="Voicemails"         value={data.total_voicemails}          accent="purple" />
        <MetricCard label="Interested"         value={data.total_interested}          accent="green"  />
        <MetricCard label="Offer Rejected"     value={data.total_offer_rejected}      accent="red"    />
        <MetricCard label="Not Picked Up"      value={data.total_not_picked_up}       accent="gray"   />
        <MetricCard label="Requested Callback" value={data.total_requested_callback}  accent="blue"   />
      </div>

      {chartData.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-gray-800">Daily Calls Made</h3>
              <p className="text-xs text-gray-400">Last {Math.min(chartData.length, 30)} days</p>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-blue-500 inline-block" />
              <span className="text-xs text-gray-500">Calls sent</span>
            </div>
          </div>
          <BarChart data={chartData} height={130} />
        </div>
      )}

      {data.total_calls_sent > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <h3 className="text-sm font-semibold text-gray-800 mb-4">Call Outcome Breakdown</h3>
          <div className="space-y-3">
            {[
              { label: "Picked Up",    value: data.total_calls_picked_up,     color: "bg-green-500"  },
              { label: "Voicemails",   value: data.total_voicemails,          color: "bg-purple-400" },
              { label: "Not Picked Up",value: data.total_not_picked_up,       color: "bg-gray-400"   },
              { label: "Interested",   value: data.total_interested,          color: "bg-orange-500" },
              { label: "Appointments", value: data.total_appointments_booked, color: "bg-blue-500"   },
            ].map((row) => {
              const pct = data.total_calls_sent > 0
                ? Math.round((Number(row.value) / data.total_calls_sent) * 100) : 0;
              return (
                <div key={row.label}>
                  <div className="flex justify-between text-xs text-gray-600 mb-1">
                    <span>{row.label}</span>
                    <span className="font-semibold">{row.value} ({pct}%)</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2">
                    <div className={`h-2 rounded-full ${row.color} transition-all`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Internal DB email analytics section ───────────────────────────────────────

function DbEmailSection({ data }: { data: DbEmailAnalyticsData }) {
  const openRate  = data.total_emails_sent > 0
    ? Math.round((data.total_opened / data.total_emails_sent) * 100) : 0;
  const replyRate = data.total_emails_sent > 0
    ? Math.round((data.total_replied / data.total_emails_sent) * 100) : 0;
  const bounceRate = data.total_emails_sent > 0
    ? Math.round((data.total_bounced / data.total_emails_sent) * 100) : 0;

  return (
    <div className="mt-8">
      {/* Divider header */}
      <div className="flex items-center gap-3 mb-5">
        <div className="h-px flex-1 bg-gray-200" />
        <div className="flex items-center gap-2 px-3 py-1.5 bg-teal-50 border border-teal-200 rounded-full">
          <span className="text-xs font-bold text-teal-700">Internal Email Analytics</span>
          <span className="text-[10px] text-teal-500">from email_analytics table</span>
        </div>
        <div className="h-px flex-1 bg-gray-200" />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        <MetricCard label="Emails Sent"      value={data.total_emails_sent}    accent="teal"   />
        <MetricCard label="Opened"           value={data.total_opened}         sub={`${openRate}% open rate`}   accent="orange" />
        <MetricCard label="Replied"          value={data.total_replied}        sub={`${replyRate}% reply rate`} accent="purple" />
        <MetricCard label="Appointments"     value={data.total_appointments}   accent="green"  />
        <MetricCard label="Bounced"          value={data.total_bounced}        sub={`${bounceRate}% bounce`}    accent="red"    />
        <MetricCard label="Unsubscribed"     value={data.total_unsubscribed}   accent="gray"   />
        <MetricCard label="Clicks"           value={data.total_clicks}         accent="blue"   />
        <MetricCard label="Meetings Booked"  value={data.total_email_meetings} accent="green"  />
      </div>

      {data.total_emails_sent > 0 && (
        <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
          <h3 className="text-sm font-semibold text-gray-800 mb-4">Email Engagement Breakdown</h3>
          <div className="space-y-3">
            {[
              { label: "Open Rate",    value: data.total_opened,       color: "bg-orange-500" },
              { label: "Reply Rate",   value: data.total_replied,      color: "bg-purple-500" },
              { label: "Click Rate",   value: data.total_clicks,       color: "bg-blue-500"   },
              { label: "Bounce Rate",  value: data.total_bounced,      color: "bg-red-400"    },
              { label: "Unsubscribed", value: data.total_unsubscribed, color: "bg-gray-400"   },
            ].map((row) => {
              const pct = Math.round((Number(row.value) / data.total_emails_sent) * 100);
              return (
                <div key={row.label}>
                  <div className="flex justify-between text-xs text-gray-600 mb-1">
                    <span>{row.label}</span>
                    <span className="font-semibold">{row.value} ({pct}%)</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2">
                    <div className={`h-2 rounded-full ${row.color} transition-all`} style={{ width: `${Math.min(pct, 100)}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Instantly / Email analytics panel ────────────────────────────────────────

function EmailAnalyticsPanel({
  instantlyData,
  dbData,
  campaignType,
  onCampaignTypeChange,
}: {
  instantlyData: InstantlyAnalyticsData | null | undefined;
  dbData: DbEmailAnalyticsData | null | undefined;
  campaignType: CampaignType;
  onCampaignTypeChange: (v: CampaignType) => void;
}) {
  const summary  = instantlyData?.summary  as Record<string, unknown> | null | undefined;
  const campaign = instantlyData?.campaign as Record<string, unknown> | null | undefined;

  const metrics: Array<{ label: string; value: number | string; accent: string }> = [];
  if (summary) {
    const keys: Array<[string, string, string]> = [
      ["emails_sent",      "Emails Sent",  "blue"   ],
      ["emails_delivered", "Delivered",    "green"  ],
      ["emails_opened",    "Opened",       "orange" ],
      ["unique_opens",     "Unique Opens", "orange" ],
      ["emails_replied",   "Replied",      "purple" ],
      ["bounces",          "Bounced",      "red"    ],
      ["unsubscribes",     "Unsubscribed", "gray"   ],
    ];
    for (const [k, label, accent] of keys) {
      if (k in summary) {
        metrics.push({ label, value: Number(summary[k]) || 0, accent });
      }
    }
  }

  const openRate = (summary?.["emails_sent"] && summary?.["unique_opens"])
    ? Math.round((Number(summary["unique_opens"]) / Number(summary["emails_sent"])) * 100)
    : null;
  const replyRate = (summary?.["emails_sent"] && summary?.["emails_replied"])
    ? Math.round((Number(summary["emails_replied"]) / Number(summary["emails_sent"])) * 100)
    : null;

  return (
    <div className="space-y-5">
      {/* Campaign type selector */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-800">Email Analytics</h2>
          <p className="text-xs text-gray-400">Instantly campaign data + internal DB metrics</p>
        </div>
        <CampaignTypeSelector value={campaignType} onChange={onCampaignTypeChange} />
      </div>

      {/* ── Section 1: Instantly API ── */}
      <div className="flex items-center gap-3">
        <div className="h-px flex-1 bg-gray-200" />
        <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 border border-blue-200 rounded-full">
          <span className="text-xs font-bold text-blue-700">Instantly Campaign Analytics</span>
          <span className="text-[10px] text-blue-400">live from Instantly API</span>
        </div>
        <div className="h-px flex-1 bg-gray-200" />
      </div>

      {instantlyData ? (
        <>
          {/* Campaign info banner */}
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-blue-500 font-semibold uppercase tracking-wider">Active Campaign</p>
              <p className="text-base font-bold text-blue-900 mt-0.5">{instantlyData.campaign_name}</p>
              <p className="text-xs font-mono text-blue-400 mt-0.5">{instantlyData.campaign_id}</p>
            </div>
            {campaign?.["status"] != null && (
              <span className="text-xs px-3 py-1 rounded-full bg-blue-600 text-white font-medium capitalize">
                {String(campaign["status"])}
              </span>
            )}
          </div>

          {metrics.length > 0 ? (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                {metrics.map((m) => (
                  <MetricCard key={m.label} label={m.label} value={m.value} accent={m.accent} />
                ))}
              </div>

              {(openRate !== null || replyRate !== null) && (
                <div className="grid grid-cols-2 gap-3">
                  {openRate !== null && (
                    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
                      <p className="text-xs text-gray-500 mb-2">Open Rate</p>
                      <p className="text-3xl font-bold text-orange-600">{openRate}%</p>
                      <div className="mt-3 w-full bg-gray-100 rounded-full h-3">
                        <div className="h-3 rounded-full bg-orange-500" style={{ width: `${Math.min(openRate, 100)}%` }} />
                      </div>
                    </div>
                  )}
                  {replyRate !== null && (
                    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
                      <p className="text-xs text-gray-500 mb-2">Reply Rate</p>
                      <p className="text-3xl font-bold text-purple-600">{replyRate}%</p>
                      <div className="mt-3 w-full bg-gray-100 rounded-full h-3">
                        <div className="h-3 rounded-full bg-purple-500" style={{ width: `${Math.min(replyRate, 100)}%` }} />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
              Campaign analytics not yet available — will appear once the campaign is active.
            </div>
          )}
        </>
      ) : (
        <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
          No email analytics data. Make sure your Instantly campaign ID is configured in Email Sequences.
        </div>
      )}

      {/* ── Section 2: Internal DB email analytics ── */}
      {dbData ? (
        <DbEmailSection data={dbData} />
      ) : (
        <div className="mt-8">
          <div className="flex items-center gap-3 mb-5">
            <div className="h-px flex-1 bg-gray-200" />
            <div className="flex items-center gap-2 px-3 py-1.5 bg-teal-50 border border-teal-200 rounded-full">
              <span className="text-xs font-bold text-teal-700">Internal Email Analytics</span>
            </div>
            <div className="h-px flex-1 bg-gray-200" />
          </div>
          <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
            No internal email analytics data yet.
          </div>
        </div>
      )}
    </div>
  );
}

// ── Overview charts ───────────────────────────────────────────────────────────

function ActivityBreakdown({ data }: { data: DashboardData }) {
  const total = Number(data.calls_sent_today) + Number(data.sms_sent_today) + Number(data.emails_sent_today);
  const rows = [
    { label: "Calls",  value: Number(data.calls_sent_today),  color: "bg-cyan-500"   },
    { label: "SMS",    value: Number(data.sms_sent_today),    color: "bg-indigo-500" },
    { label: "Emails", value: Number(data.emails_sent_today), color: "bg-orange-400" },
  ];
  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
      <h3 className="text-sm font-semibold text-gray-800 mb-1">Activity Breakdown</h3>
      <p className="text-xs text-gray-400 mb-4">Today&apos;s outreach by channel</p>
      <div className="space-y-3">
        {rows.map((row) => {
          const pct = total > 0 ? Math.round((row.value / total) * 100) : 0;
          return (
            <div key={row.label}>
              <div className="flex justify-between text-xs text-gray-600 mb-1">
                <span className="font-medium">{row.label}</span>
                <span className="font-semibold text-gray-700">{pct}% <span className="text-gray-400 font-normal">({row.value})</span></span>
              </div>
              <div className="w-full bg-gray-100 rounded-full h-2.5">
                <div
                  className={`h-2.5 rounded-full ${row.color} transition-all`}
                  style={{ width: `${pct}%`, minWidth: row.value > 0 ? "4px" : "0" }}
                />
              </div>
            </div>
          );
        })}
      </div>
      {total === 0 && (
        <p className="text-xs text-gray-300 text-center mt-2">No activity today yet</p>
      )}
    </div>
  );
}

function LeadStatusDonut({ data }: { data: DashboardData }) {
  const active    = Number(data.active_leads);
  const completed = Number(data.completed_leads);
  const total     = active + completed;
  const radius    = 36;
  const circ      = 2 * Math.PI * radius;
  const activePct    = total > 0 ? active / total : 0;
  const completedPct = total > 0 ? completed / total : 0;
  const activeDash    = activePct * circ;
  const completedDash = completedPct * circ;
  // active arc starts at top (rotate -90deg), completed follows
  const activeOffset    = 0;
  const completedOffset = -(activeDash);

  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5 flex flex-col items-center">
      <h3 className="text-sm font-semibold text-gray-800 mb-1 self-start">Lead Status</h3>
      <p className="text-xs text-gray-400 mb-4 self-start">Active vs Completed</p>
      <div className="relative flex items-center justify-center" style={{ width: 100, height: 100 }}>
        <svg width="100" height="100" viewBox="0 0 100 100" style={{ transform: "rotate(-90deg)" }}>
          {total === 0 ? (
            <circle cx="50" cy="50" r={radius} fill="none" stroke="#e5e7eb" strokeWidth="12" />
          ) : (
            <>
              {/* Active — blue */}
              <circle
                cx="50" cy="50" r={radius}
                fill="none" stroke="#3b82f6" strokeWidth="12"
                strokeDasharray={`${activeDash} ${circ - activeDash}`}
                strokeDashoffset={activeOffset}
                strokeLinecap="butt"
              />
              {/* Completed — green */}
              <circle
                cx="50" cy="50" r={radius}
                fill="none" stroke="#22c55e" strokeWidth="12"
                strokeDasharray={`${completedDash} ${circ - completedDash}`}
                strokeDashoffset={completedOffset}
                strokeLinecap="butt"
              />
            </>
          )}
        </svg>
        <div className="absolute flex flex-col items-center">
          <span className="text-lg font-bold text-gray-900">{total}</span>
          <span className="text-[10px] text-gray-400 leading-none">total</span>
        </div>
      </div>
      <div className="flex gap-4 mt-3">
        <div className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-blue-500 inline-block" />
          <span className="text-xs text-gray-600">Active <span className="font-semibold">{active}</span></span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-green-500 inline-block" />
          <span className="text-xs text-gray-600">Done <span className="font-semibold">{completed}</span></span>
        </div>
      </div>
    </div>
  );
}

function OutreachFunnel({ data }: { data: DashboardData }) {
  const totalSent = Number(data.total_sent_today);
  const replies   = Number(data.replies_received);
  const errors    = Number(data.errors_today);
  const steps = [
    { label: "Total Sent Today", value: totalSent, color: "bg-blue-500",   width: 100 },
    { label: "Replies Received", value: replies,   color: "bg-green-500",  width: totalSent > 0 ? Math.max(Math.round((replies / totalSent) * 100), replies > 0 ? 20 : 0) : 0 },
    { label: "Errors",           value: errors,    color: "bg-red-400",    width: totalSent > 0 ? Math.max(Math.round((errors  / totalSent) * 100), errors  > 0 ? 20 : 0) : 0 },
  ];
  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm p-5">
      <h3 className="text-sm font-semibold text-gray-800 mb-1">Outreach Funnel</h3>
      <p className="text-xs text-gray-400 mb-4">Sent → Replies → Errors</p>
      <div className="space-y-2.5">
        {steps.map((step) => (
          <div key={step.label}>
            <div className="flex justify-between text-xs text-gray-600 mb-1">
              <span>{step.label}</span>
              <span className="font-semibold">{step.value}</span>
            </div>
            <div className="w-full bg-gray-100 rounded-sm h-5 overflow-hidden">
              <div
                className={`h-5 ${step.color} rounded-sm transition-all flex items-center justify-end pr-1.5`}
                style={{ width: `${step.width}%`, minWidth: step.value > 0 ? "2rem" : "0" }}
              >
                {step.width >= 25 && (
                  <span className="text-[10px] text-white font-semibold">{step.width}%</span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Overview section ──────────────────────────────────────────────────────────

function OverviewPanel({ data }: { data: DashboardData }) {
  return (
    <div className="space-y-5">
      {/* 8 metric cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        <StatsCard label="Active Leads"     value={data.active_leads}     accent="blue"   />
        <StatsCard label="Completed"        value={data.completed_leads}  accent="green"  />
        <StatsCard label="Calls Today"      value={data.calls_sent_today}  accent="purple" />
        <StatsCard label="SMS Today"        value={data.sms_sent_today}    accent="purple" />
        <StatsCard label="Emails Today"     value={data.emails_sent_today} accent="yellow" />
        <StatsCard label="Replies Received" value={data.replies_received}  accent="green"  />
        <StatsCard label="Errors Today"     value={data.errors_today}      accent="red"    />
        <StatsCard label="Total Sent Today" value={data.total_sent_today}  accent="blue"   />
      </div>

      {/* Visual charts row */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="lg:col-span-2">
          <ActivityBreakdown data={data} />
        </div>
        <div className="lg:col-span-1">
          <LeadStatusDonut data={data} />
        </div>
        <div className="lg:col-span-1">
          <OutreachFunnel data={data} />
        </div>
      </div>
    </div>
  );
}

// ── Tab definitions ───────────────────────────────────────────────────────────

const TABS = [
  { key: "overview", label: "Overview",       icon: "📊" },
  { key: "sms",      label: "SMS Analytics",  icon: "📱" },
  { key: "calls",    label: "Call Analytics", icon: "📞" },
  { key: "email",    label: "Email Analytics", icon: "📧" },
] as const;

type TabKey = typeof TABS[number]["key"];

// ── Skeletons ────────────────────────────────────────────────────────────────

function DashboardSkeleton() {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="rounded-lg bg-white shadow-sm border border-gray-100 border-l-4 border-l-gray-200 p-5 animate-pulse">
          <div className="h-4 bg-gray-200 rounded mb-2 w-24" />
          <div className="h-8 bg-gray-200 rounded w-16" />
        </div>
      ))}
    </div>
  );
}

function AnalyticsSkeleton() {
  return (
    <div className="space-y-4 animate-pulse">
      <div className="grid grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-20 bg-gray-100 rounded-xl" />
        ))}
      </div>
      <div className="h-52 bg-gray-100 rounded-xl" />
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function DashboardPage() {
  const [activeTab, setActiveTab]       = useState<TabKey>("overview");
  const [campaignType, setCampaignType] = useState<CampaignType>("mql");

  const leadTypeParam = campaignType;

  const { data: overview, isLoading: ovLoading, error: ovError, dataUpdatedAt } = useQuery({
    queryKey: ["dashboard", campaignType],
    queryFn: () => fetchDashboard({ lead_type: leadTypeParam ?? "mql" }),
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  const { data: smsData, isLoading: smsLoading } = useQuery({
    queryKey: ["analytics-sms"],
    queryFn: fetchSmsAnalytics,
    enabled: activeTab === "sms",
    staleTime: 120_000,
  });

  const { data: callData, isLoading: callLoading } = useQuery({
    queryKey: ["analytics-calls"],
    queryFn: fetchCallAnalytics,
    enabled: activeTab === "calls",
    staleTime: 120_000,
  });

  const { data: emailData, isLoading: emailLoading } = useQuery({
    queryKey: ["analytics-email"],
    queryFn: fetchInstantlyAnalytics,
    enabled: activeTab === "email",
    staleTime: 120_000,
  });

  const { data: dbEmailData, isLoading: dbEmailLoading } = useQuery({
    queryKey: ["analytics-email-db"],
    queryFn: fetchDbEmailAnalytics,
    enabled: activeTab === "email",
    staleTime: 120_000,
  });

  const mqlOutreachLeadType = leadTypeParam ?? "mql";
  const { data: mqlOutreachData, isLoading: mqlOutreachLoading } = useQuery({
    queryKey: ["analytics-mql-outreach", campaignType],
    queryFn: () => fetchMqlOutreachAnalytics({ lead_type: mqlOutreachLeadType }),
    enabled: activeTab === "sms" || activeTab === "calls",
    staleTime: 120_000,
  });

  const lastUpdated = dataUpdatedAt ? new Date(dataUpdatedAt).toLocaleTimeString() : null;

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Outreach metrics — auto-refreshes every 30s
            {lastUpdated && <span className="ml-2 text-gray-400">· Updated {lastUpdated}</span>}
          </p>
        </div>
      </div>

      {ovError && (
        <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
          Failed to load dashboard data. Check that the API server is running.
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 rounded-xl p-1 mb-6 w-fit">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key)}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold transition-all ${
              activeTab === t.key
                ? "bg-white text-gray-900 shadow-sm"
                : "text-gray-500 hover:text-gray-700"
            }`}
          >
            <span>{t.icon}</span> {t.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {activeTab === "overview" && (
        <>
          <div className="flex items-center justify-between mb-5">
            <p className="text-xs text-gray-400">Showing stats for selected lead type</p>
            <CampaignTypeSelector value={campaignType} onChange={setCampaignType} />
          </div>
          {ovLoading ? <DashboardSkeleton /> : overview ? <OverviewPanel data={overview} /> : (
            <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
              No overview data available.
            </div>
          )}
        </>
      )}

      {activeTab === "sms" && (
        <>
          <div className="flex items-center justify-between mb-5">
            <p className="text-xs text-gray-400">SMS analytics (aggregate across all leads)</p>
            <CampaignTypeSelector value={campaignType} onChange={setCampaignType} />
          </div>
          {smsLoading ? <AnalyticsSkeleton /> :
           smsData ? <SmsAnalyticsPanel data={smsData} /> :
           <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
             No SMS analytics data available yet.
           </div>}
          {mqlOutreachLoading ? <AnalyticsSkeleton /> :
           mqlOutreachData ? <MqlOutreachStatsPanel data={mqlOutreachData} channel="sms" /> : null}
        </>
      )}

      {activeTab === "calls" && (
        <>
          <div className="flex items-center justify-between mb-5">
            <p className="text-xs text-gray-400">Call analytics (aggregate across all leads)</p>
            <CampaignTypeSelector value={campaignType} onChange={setCampaignType} />
          </div>
          {callLoading ? <AnalyticsSkeleton /> :
           callData ? <CallAnalyticsPanel data={callData} /> :
           <div className="bg-white rounded-xl border border-gray-100 p-8 text-center text-gray-400 text-sm">
             No call analytics data available yet.
           </div>}
          {mqlOutreachLoading ? <AnalyticsSkeleton /> :
           mqlOutreachData ? <MqlOutreachStatsPanel data={mqlOutreachData} channel="calls" /> : null}
        </>
      )}

      {activeTab === "email" && (
        (emailLoading || dbEmailLoading) ? <AnalyticsSkeleton /> :
        <EmailAnalyticsPanel
          instantlyData={emailData}
          dbData={dbEmailData}
          campaignType={campaignType}
          onCampaignTypeChange={setCampaignType}
        />
      )}
    </div>
  );
}
