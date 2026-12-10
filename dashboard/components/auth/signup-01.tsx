"use client"

import { useSignUp, useClerk } from "@clerk/nextjs"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Eye, EyeOff, Loader2 } from "lucide-react"
import { toast } from "sonner"

const ALLOWED_DOMAINS = ["{PRODUCT_DOMAIN}", "{BUSINESS_DOMAIN}"]
const AFTER_SIGN_UP_URL = "/dashboard"

function isAllowedEmail(email: string): boolean {
  const trimmed = email.trim().toLowerCase()
  if (!trimmed || !trimmed.includes("@")) return false
  const domain = trimmed.split("@")[1]
  return ALLOWED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))
}

export function Signup01() {
  const { isLoaded, signUp } = useSignUp()
  const { setActive } = useClerk()
  const router = useRouter()
  const [code, setCode] = useState("")
  const [showVerification, setShowVerification] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isLoaded || !signUp) {
      console.warn("[SignUp] ⚠️ SignUp is not loaded yet.")
      return
    }

    const form = e.currentTarget
    const firstName = (form.elements.namedItem("firstName") as HTMLInputElement)?.value.trim() ?? ""
    const lastName = (form.elements.namedItem("lastName") as HTMLInputElement)?.value.trim() ?? ""
    const emailAddress = (form.elements.namedItem("email") as HTMLInputElement).value.trim()
    const password = (form.elements.namedItem("password") as HTMLInputElement).value

    if (!isAllowedEmail(emailAddress)) {
      console.warn("[SignUp] 🚫 Restricted domain:", emailAddress)
      toast.error("Access restricted. Only @{PRODUCT_DOMAIN} and @{BUSINESS_DOMAIN} email addresses can sign up.")
      return
    }

    console.log("[SignUp] 🚀 Starting sign-up for:", emailAddress)
    setIsLoading(true)
    try {
      const result = await signUp.create({
        emailAddress,
        password,
        firstName: firstName || undefined,
        lastName: lastName || undefined,
      })
      console.log("[SignUp] ✅ Create status:", result.status)

      console.log("[SignUp] 📧 Preparing verification...")
      await signUp.prepareEmailAddressVerification({ strategy: "email_code" })
      setShowVerification(true)
      toast.success("Verification code sent to your email!")
    } catch (err: any) {
      console.error("[SignUp] ❌ Error during sign-up:", err)
      const msg = err.errors?.[0]?.message || "An error occurred while creating your account."
      toast.error(msg)
    } finally {
      setIsLoading(false)
    }
  }

  const handleVerify = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isLoaded || !signUp) return

    console.log("[SignUp] 🚀 Verifying code:", code)
    setIsLoading(true)
    try {
      const result = await signUp.attemptEmailAddressVerification({ code })
      console.log("[SignUp] ✅ Verification status:", result.status)

      if (result.status === "complete") {
        console.log("[SignUp] 🎉 Success! Setting session:", result.createdSessionId)
        if (setActive) {
          await setActive({ session: result.createdSessionId })
          toast.success("Account verified! Redirecting...")
          router.push(AFTER_SIGN_UP_URL)
        }
      } else {
        console.info("[SignUp] ℹ️ Verification status (incomplete):", result.status)
        toast.info(`Status: ${result.status}`)
      }
    } catch (err: any) {
      console.error("[SignUp] ❌ Verification error:", err)
      toast.error(err.errors?.[0]?.message || "Invalid verification code.")
    } finally {
      setIsLoading(false)
    }
  }

  if (showVerification) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100 px-4 py-6">
        <div className="w-full max-w-[420px] shrink-0">
          <Card className="w-full rounded-2xl border-0 shadow-xl shadow-slate-200/50 ring-1 ring-slate-200/60">
            <CardHeader className="space-y-1 pb-1 pt-5">
              <CardTitle className="text-xl font-semibold">Verify your email</CardTitle>
              <CardDescription>Enter the code we sent to your email.</CardDescription>
            </CardHeader>
            <CardContent className="w-full px-5 pb-5 pt-1">
              <form onSubmit={handleVerify} className="block w-full space-y-4">
                <div className="block w-full space-y-1.5">
                  <Label htmlFor="code">Verification code</Label>
                  <Input
                    id="code"
                    name="code"
                    type="text"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="000000"
                    autoComplete="one-time-code"
                    className="h-10 w-full px-3"
                  />
                </div>
                <Button type="submit" className="h-11 w-full px-4" disabled={isLoading}>
                  {isLoading ? (
                    <div className="flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Verifying…</span>
                    </div>
                  ) : (
                    "Verify"
                  )}
                </Button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      console.log("[SignUp] 📧 Resending code...")
                      await signUp.prepareEmailAddressVerification({ strategy: "email_code" })
                      toast.success("New code sent!")
                    } catch (err) {
                      console.error("[SignUp] ❌ Resend error:", err)
                      toast.error("Failed to resend code.")
                    }
                  }}
                  className="w-full text-center text-sm text-primary hover:underline"
                >
                  Send new code
                </button>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (!isLoaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100">
        <Loader2 className="h-8 w-8 animate-spin text-slate-300" />
      </div>
    )
  }

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100 px-4 py-6">
      <div className="w-full max-w-[420px] shrink-0">
        <Card className="w-full rounded-2xl border-0 shadow-xl shadow-slate-200/50 ring-1 ring-slate-200/60">
          <CardHeader className="space-y-1 pb-1 pt-5 text-center">
            <CardTitle className="text-2xl font-semibold tracking-tight">Sign up</CardTitle>
            <CardDescription className="text-slate-500">
              Use your work email from {"{PRODUCT_DOMAIN}"} or {"{BUSINESS_DOMAIN}"}.
            </CardDescription>
          </CardHeader>
          <CardContent className="w-full px-5 pb-5 pt-1">
            <form onSubmit={handleSubmit} className="block w-full space-y-4">
              <div className="grid w-full grid-cols-2 gap-3">
                <div className="block w-full">
                  <Label htmlFor="firstName" className="text-slate-700">First name</Label>
                  <Input
                    id="firstName"
                    name="firstName"
                    type="text"
                    placeholder="First name"
                    autoComplete="given-name"
                    className="mt-1.5 h-10 w-full px-3"
                  />
                </div>
                <div className="block w-full">
                  <Label htmlFor="lastName" className="text-slate-700">Last name</Label>
                  <Input
                    id="lastName"
                    name="lastName"
                    type="text"
                    placeholder="Last name"
                    autoComplete="family-name"
                    className="mt-1.5 h-10 w-full px-3"
                  />
                </div>
              </div>
              <div className="block w-full">
                <Label htmlFor="email" className="text-slate-700">Email</Label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  placeholder="person@example.com or person@example.com"
                  autoComplete="email"
                  required
                  className="mt-1.5 h-10 w-full px-3"
                />
              </div>
              <div className="block w-full">
                <Label htmlFor="password" className="text-slate-700">Password</Label>
                <div className="relative mt-1.5 focus-within:z-10">
                  <Input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    required
                    className="h-10 w-full pl-3 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-0 top-0 flex h-full w-10 items-center justify-center text-slate-400 hover:text-slate-600 focus:outline-none"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
              <div className="block w-full pt-1">
                <Button
                  type="submit"
                  className="h-11 w-full px-4 py-2 text-base font-medium"
                  disabled={isLoading}
                >
                  {isLoading ? (
                    <div className="flex items-center gap-2">
                      <Loader2 className="h-5 w-5 animate-spin" />
                      <span>Creating account…</span>
                    </div>
                  ) : (
                    "Sign up"
                  )}
                </Button>
              </div>
            </form>
            <div id="clerk-captcha" className="mt-2 min-h-[40px]" />
            <p className="mt-4 text-center text-sm text-slate-500">
              Already have an account?{" "}
              <Link href="/sign-in" className="font-medium text-slate-900 underline underline-offset-2 hover:no-underline">
                Sign in
              </Link>
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
