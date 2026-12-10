"use client"

import { useState } from "react"
import { Users, Search, Plus, MoreHorizontal, Mail, Shield, Trash2, Clock, Filter, ChevronDown } from "lucide-react"
import InviteMemberModal from "@/components/invite-member-modal"

// Member type definition
interface Member {
  id: string
  name: string
  email: string
  role: "Admin" | "Member" | "Viewer"
  status: "Active" | "Pending"
  lastActive: string
}

export default function MembersPage() {
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false)
  const [members, setMembers] = useState<Member[]>([])
  const [subAccounts, setSubAccounts] = useState<any[]>([])
  const [searchQuery, setSearchQuery] = useState("")
  const [roleFilter, setRoleFilter] = useState<string | null>(null)
  const [showRoleFilter, setShowRoleFilter] = useState(false)

  // Filter members based on search and role
  const filteredMembers = (members || []).filter((member) => {
    const name = member.name || ""
    const email = member.email || ""
    const query = (searchQuery || "").toLowerCase()
    const matchesSearch = !searchQuery || 
      name.toLowerCase().includes(query) || 
      email.toLowerCase().includes(query)

    const matchesRole = !roleFilter || member.role === roleFilter

    return matchesSearch && matchesRole
  })

  // Handle member deletion
  const deleteMember = (id: string) => {
    setMembers(prev => (prev || []).filter(m => m.id !== id))
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <main className="p-6">
        <div className="max-w-6xl mx-auto">
          <div className="flex justify-between items-center mb-6">
            <div>
              <h1 className="text-2xl font-bold mb-1">Team Members</h1>
              <p className="text-sm text-muted-foreground">Manage your team and their access permissions</p>
            </div>
            <button
              onClick={() => setIsInviteModalOpen(true)}
              className="flex items-center gap-2 bg-primary text-primary-foreground hover:bg-primary/90 py-2 px-4 rounded-lg text-sm transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Invite Member</span>
            </button>
          </div>

          {/* Filters and Search */}
          <div className="flex flex-col sm:flex-row gap-3 mb-6">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-5 h-5" />
              <input
                type="text"
                placeholder="Search by name or email..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full bg-background border border-input rounded-lg py-2.5 pl-10 pr-4 text-foreground placeholder-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <div className="flex gap-2">
              {/* Role Filter */}
              <div className="relative">
                <button
                  onClick={() => setShowRoleFilter(!showRoleFilter)}
                  className="flex items-center gap-2 bg-background hover:bg-secondary/50 border border-input rounded-lg py-2.5 px-4 text-foreground transition-colors"
                >
                  <Filter className="w-4 h-4" />
                  <span>{roleFilter || "Role"}</span>
                  <ChevronDown className="w-4 h-4" />
                </button>

                {showRoleFilter && (
                  <div className="absolute right-0 mt-1 w-40 bg-card border border-border rounded-lg shadow-lg z-10 animate-fadeIn">
                    <button
                      onClick={() => {
                        setRoleFilter(null)
                        setShowRoleFilter(false)
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-secondary text-foreground"
                    >
                      All Roles
                    </button>
                    <button
                      onClick={() => {
                        setRoleFilter("Admin")
                        setShowRoleFilter(false)
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-secondary text-foreground"
                    >
                      Admin
                    </button>
                    <button
                      onClick={() => {
                        setRoleFilter("Member")
                        setShowRoleFilter(false)
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-secondary text-foreground"
                    >
                      Member
                    </button>
                    <button
                      onClick={() => {
                        setRoleFilter("Viewer")
                        setShowRoleFilter(false)
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-secondary text-foreground"
                    >
                      Viewer
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Members Table */}
          <div className="theme-card overflow-hidden">
            {/* Table Header */}
            <div className="grid grid-cols-12 gap-4 p-4 border-b border-border bg-secondary/50">
              <div className="col-span-4 text-sm font-medium text-muted-foreground">Member</div>
              <div className="col-span-3 text-sm font-medium text-muted-foreground">Role</div>
              <div className="col-span-2 text-sm font-medium text-muted-foreground">Status</div>
              <div className="col-span-2 text-sm font-medium text-muted-foreground">Last Active</div>
              <div className="col-span-1 text-sm font-medium text-muted-foreground text-right">Actions</div>
            </div>

            {/* Table Body */}
            {filteredMembers.length > 0 ? (
              filteredMembers.map((member) => (
                <div
                  key={member.id}
                  className="grid grid-cols-12 gap-4 p-4 border-b border-border last:border-0 hover:bg-secondary/30 transition-colors"
                >
                  <div className="col-span-4 flex items-center gap-3">
                    <div className="w-10 h-10 bg-secondary rounded-full flex items-center justify-center">
                      <span className="text-sm font-medium">
                        {(member.name || "U")
                          .split(" ")
                          .map((n) => n[0])
                          .join("")}
                      </span>
                    </div>
                    <div className="flex flex-col">
                      <div className="text-sm font-medium">{member.name || "Unnamed"}</div>
                      <div className="text-xs text-muted-foreground">{member.email || "N/A"}</div>
                    </div>
                  </div>

                  <div className="col-span-3 flex items-center">
                    <div className="flex items-center gap-1.5 text-sm">
                      <Shield className="w-3.5 h-3.5 text-muted-foreground" />
                      {member.role || "Member"}
                    </div>
                  </div>

                  <div className="col-span-2 flex items-center">
                    <div
                      className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${
                        member.status === "Active"
                          ? "bg-green-500/20 text-green-400"
                          : "bg-yellow-500/20 text-yellow-400"
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-current"></span>
                      {member.status || "Active"}
                    </div>
                  </div>

                  <div className="col-span-2 flex items-center">
                    <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
                      <Clock className="w-3.5 h-3.5" />
                      {member.lastActive || "Never"}
                    </div>
                  </div>

                  <div className="col-span-1 flex items-center justify-end">
                    <div className="relative group">
                      <button className="p-1.5 hover:bg-secondary rounded-md transition-colors text-muted-foreground">
                        <MoreHorizontal className="w-4 h-4" />
                      </button>

                      {/* Dropdown menu */}
                      <div className="absolute right-0 mt-1 w-48 bg-card border border-border rounded-lg shadow-lg z-10 hidden group-hover:block animate-fadeIn">
                        <button className="w-full text-left px-4 py-2 hover:bg-secondary text-foreground text-sm">
                          Edit Permissions
                        </button>
                        <button
                          onClick={() => deleteMember(member.id)}
                          className="w-full text-left px-4 py-2 hover:bg-secondary text-red-500 text-sm"
                        >
                          Remove Member
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-12 text-center">
                <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-secondary mb-4">
                  <Users className="w-6 h-6 text-muted-foreground" />
                </div>
                <h3 className="text-lg font-medium mb-1">No members found</h3>
                <p className="text-sm text-muted-foreground">Try adjusting your search or filters</p>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Invite Member Modal */}
      <InviteMemberModal
        isOpen={isInviteModalOpen}
        onClose={() => setIsInviteModalOpen(false)}
        subAccounts={subAccounts || []}
      />
    </div>
  )
}