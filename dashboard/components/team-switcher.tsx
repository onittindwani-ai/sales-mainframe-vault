"use client"

import * as React from "react"
import { ChevronsUpDown } from "lucide-react"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
interface Team {
  id: string
  name: string
  logo: React.ComponentType<{ className?: string }> | null
  plan?: string
}

interface TeamSwitcherProps {
  teams: Team[]
}

export function TeamSwitcher({ teams }: TeamSwitcherProps) {
  const [open, setOpen] = React.useState(false)
  const [selectedTeam, setSelectedTeam] = React.useState(teams[0])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className={cn(
            "w-full justify-between border border-border bg-background px-2 py-1.5 h-auto hover:bg-muted"
          )}
        >
          <div className="flex items-center gap-2">
            {selectedTeam.logo ? (
              <selectedTeam.logo className="h-6 w-6" />
            ) : (
              <div className="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center">
                <span className="text-xs font-semibold text-primary">
                  {selectedTeam.name.charAt(0)}
                </span>
              </div>
            )}
            <div className="flex flex-col items-start">
              <span className="text-sm font-medium text-foreground">{selectedTeam.name}</span>
              {selectedTeam.plan && (
                <Badge variant="secondary" className="text-xs mt-0.5">
                  {selectedTeam.plan}
                </Badge>
              )}
            </div>
          </div>
          <ChevronsUpDown className="ml-auto h-4 w-4 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <div className="p-2">
          {teams.map((team) => (
            <button
              key={team.id}
              onClick={() => {
                setSelectedTeam(team)
                setOpen(false)
              }}
              className={cn(
                "w-full flex items-center gap-2 rounded-lg p-2 text-left transition-colors hover:bg-muted",
                selectedTeam.id === team.id && "bg-muted"
              )}
            >
              {team.logo ? (
                <team.logo className="h-6 w-6" />
              ) : (
                <div className="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center">
                  <span className="text-xs font-semibold text-primary">
                    {team.name.charAt(0)}
                  </span>
                </div>
              )}
              <div className="flex flex-col items-start">
                <span className="text-sm font-medium text-foreground">{team.name}</span>
                {team.plan && (
                  <Badge variant="secondary" className="text-xs mt-0.5">
                    {team.plan}
                  </Badge>
                )}
              </div>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

