import { cn } from "@/lib/utils";

interface StatusBadgeProps {
  value: string;
  type?: "status" | "action";
  className?: string;
}

const STATUS_COLORS: Record<string, string> = {
  sent: "bg-green-100 text-green-800",
  failed: "bg-red-100 text-red-800",
  skipped: "bg-yellow-100 text-yellow-800",
  no_answer: "bg-gray-100 text-gray-700",
  active: "bg-blue-100 text-blue-800",
  completed: "bg-green-100 text-green-800",
  paused: "bg-yellow-100 text-yellow-800",
  error: "bg-red-100 text-red-800",
};

const ACTION_COLORS: Record<string, string> = {
  call: "bg-blue-100 text-blue-800",
  sms: "bg-purple-100 text-purple-800",
  email: "bg-orange-100 text-orange-800",
};

export function StatusBadge({ value, type = "status", className }: StatusBadgeProps) {
  const colorMap = type === "action" ? ACTION_COLORS : STATUS_COLORS;
  const color = colorMap[value?.toLowerCase()] ?? "bg-gray-100 text-gray-600";

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize",
        color,
        className
      )}
    >
      {value?.replace(/_/g, " ") ?? "—"}
    </span>
  );
}
