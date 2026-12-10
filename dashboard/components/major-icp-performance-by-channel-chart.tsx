"use client"

import { useState, useEffect } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, Legend } from "recharts"
import { TrendingUp, Mail, Phone, MessageSquare, Shield, Layers } from "lucide-react"

interface ChannelPerformanceData {
  date: string
  fullDate: string
  [key: string]: any // Dynamic channel-ICP data keys
}

interface MajorICPPerformanceByChannelChartProps {
  data: ChannelPerformanceData[]
  loading?: boolean
}

const CHANNEL_ICONS = {
  "Email": Mail,
  "Call": Phone,
  "SMS": MessageSquare,
}

// 6 distinctly different colors for 6 lines (3 channels × 2 ICPs)
const LINE_COLORS = {
  "SegmentAEmailScore": "#ef4444", // Red
  "SegmentACallScore": "#f97316", // Orange
  "SegmentASmsScore": "#eab308", // Yellow
  "SegmentBEmailScore": "#22c55e", // Green
  "SegmentBCallScore": "#3b82f6", // Blue
  "SegmentBSmsScore": "#8b5cf6", // Purple
}

const ICP_COLORS = {
  "Segment A": "#ef4444", // Red
  "Segment B": "#06b6d4", // Cyan
}

export function MajorICPPerformanceByChannelChart({ data, loading = false }: MajorICPPerformanceByChannelChartProps) {
  const [animatedData, setAnimatedData] = useState<ChannelPerformanceData[]>([])
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([
    "Segment A",
    "Segment B"
  ])

  useEffect(() => {
    // Process data for multi-line chart - always show chart with axes
    if (data && data.length > 0) {
      console.log("📊 Major ICP Performance by Channel data received:", data)
      console.log("📊 Data keys found:", data.length > 0 ? Object.keys(data[0]) : [])
      setAnimatedData(data)
    } else {
      console.log("📊 No Major ICP Performance by Channel data, showing empty chart")
      setAnimatedData([])
    }
  }, [data])

  if (loading) {
    return (
      <Card className="w-full border-2 border-border bg-card shadow-xl">
        <CardHeader className="pb-4 bg-gradient-to-r from-primary/10 to-primary/5">
          <CardTitle className="flex items-center gap-2 text-lg font-semibold">
            <TrendingUp className="w-5 h-5 text-primary animate-pulse" />
            Major ICP Performance by Channel
          </CardTitle>
        </CardHeader>
        <CardContent className="p-6">
          <div className="h-96 flex items-center justify-center">
            <div className="animate-pulse text-muted-foreground">Loading ICP performance data...</div>
          </div>
        </CardContent>
      </Card>
    )
  }

  // Always show the chart with axes, even with no data
  const icpTypes = [
    "Segment A",
    "Segment B"
  ]

  return (
    <Card className="w-full border-2 border-border bg-card shadow-xl overflow-hidden">
      <CardHeader className="pb-4 bg-gradient-to-r from-primary/10 to-primary/5">
        <CardTitle className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-lg font-semibold">
            <TrendingUp className="w-5 h-5 text-primary" />
            Major ICP Performance by Channel
          </div>
          <div className="text-muted-foreground text-sm">
            Performance scores based on appointment conversion rates
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        {/* Legend */}
        <div className="mb-6 grid grid-cols-1 md:grid-cols-2 gap-3">
          {icpTypes.map((icpType) => {
            const color = ICP_COLORS[icpType as keyof typeof ICP_COLORS]
            const Icon = icpType === "Segment A" ? Shield : Layers
            const isSelected = selectedMetrics.includes(icpType)
            
            return (
              <div 
                key={icpType} 
                className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all duration-200 ${
                  isSelected 
                    ? 'bg-primary/10 border-primary/30 shadow-md' 
                    : 'bg-muted/30 border-border/50 hover:bg-muted/50'
                }`}
                onClick={() => {
                  if (isSelected) {
                    setSelectedMetrics(prev => prev.filter(m => m !== icpType))
                  } else {
                    setSelectedMetrics(prev => [...prev, icpType])
                  }
                }}
              >
                <div 
                  className="p-2 rounded-lg text-white flex-shrink-0"
                  style={{ backgroundColor: color }}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {icpType}
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        {/* Multi-line Chart */}
        <div className="h-96">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={animatedData} margin={{ top: 20, right: 30, left: 20, bottom: 80 }}>
              <XAxis 
                dataKey="date" 
                angle={animatedData.length > 7 ? -45 : 0}
                textAnchor={animatedData.length > 7 ? "end" : "middle"}
                height={80}
                interval={0}
                tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
              />
              <YAxis 
                tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }}
                label={{ value: 'Performance Score (%)', angle: -90, position: 'insideLeft', style: { textAnchor: 'middle', fill: 'hsl(var(--muted-foreground))' } }}
                domain={[0, 100]}
                tickCount={6}
              />
              <RechartsTooltip 
                content={({ active, payload, label }) => {
                  if (active && payload && payload.length) {
                    return (
                      <div className="bg-card border border-border rounded-lg p-4 shadow-lg">
                        <p className="font-semibold text-foreground mb-3">
                          {label}
                        </p>
                        {payload.map((entry: any, index: number) => (
                          <div key={index} className="flex items-center gap-2 mb-1">
                            <div 
                              className="w-3 h-3 rounded-full" 
                              style={{ backgroundColor: entry.color }}
                            ></div>
                            <span className="text-sm text-foreground">
                              {entry.name}: <span className="font-semibold">{entry.value}%</span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )
                  }
                  return null
                }}
              />
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--muted))" opacity={0.3} />
              
              {/* Generate 6 lines dynamically based on data keys */}
              {animatedData.length > 0 && Object.keys(animatedData[0]).filter(key => key.endsWith('Score')).map((dataKey) => {
                const color = LINE_COLORS[dataKey as keyof typeof LINE_COLORS] || '#8884d8'
                
                // Generate readable name from data key
                let readableName = dataKey.replace('Score', '')
                
                // Convert camelCase to readable format
                if (readableName.includes('SegmentA')) {
                  readableName = readableName.replace('SegmentA', 'Segment A - ')
                } else if (readableName.includes('SegmentB')) {
                  readableName = readableName.replace('SegmentB', 'Segment B - ')
                }
                
                // Add channel name
                if (readableName.includes('Email')) {
                  readableName = readableName.replace('Email', 'Email')
                } else if (readableName.includes('Call')) {
                  readableName = readableName.replace('Call', 'Call')
                } else if (readableName.includes('Sms')) {
                  readableName = readableName.replace('Sms', 'SMS')
                }
                
                return (
                  <Line
                    key={dataKey}
                    type="monotone"
                    dataKey={dataKey}
                    stroke={color}
                    strokeWidth={3}
                    dot={{ fill: color, strokeWidth: 2, r: 4 }}
                    activeDot={{ r: 6, stroke: color, strokeWidth: 2, fill: 'white' }}
                    name={readableName}
                    isAnimationActive={false}
                    connectNulls={false}
                  />
                )
              })}
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Performance Summary */}
        {animatedData.length > 0 && (
          <div className="mt-6 p-4 bg-muted/30 rounded-lg border border-border/50">
            <div className="text-sm text-muted-foreground">
              <p className="font-medium text-foreground mb-2">Performance Overview:</p>
              <p>This chart shows the performance scores for each channel (Email, Call, SMS) across both ICP types (Segment A, Segment B) over the selected date range.</p>
              <p className="mt-1">Performance scores are calculated as: (Appointments Booked / Activities Sent) × 100</p>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
