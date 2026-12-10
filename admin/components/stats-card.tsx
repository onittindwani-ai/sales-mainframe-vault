import { cn } from "@/lib/utils";

interface StatsCardProps {
  label: string;
  value: number | string;
  accent?: "default" | "green" | "blue" | "red" | "yellow" | "purple";
  className?: string;
}

const ACCENT_CLASSES: Record<string, string> = {
  default: "border-l-slate-400",
  green: "border-l-green-500",
  blue: "border-l-blue-500",
  red: "border-l-red-500",
  yellow: "border-l-yellow-500",
  purple: "border-l-purple-500",
};

export function StatsCard({ label, value, accent = "default", className }: StatsCardProps) {
  return (
    <div
      className={cn(
        "rounded-lg bg-white shadow-sm border border-gray-100 border-l-4 p-5 flex flex-col gap-1",
        ACCENT_CLASSES[accent],
        className
      )}
    >
      <p className="text-sm text-gray-500 font-medium">{label}</p>
      <p className="text-3xl font-bold text-gray-900">{value}</p>
    </div>
  );
}
