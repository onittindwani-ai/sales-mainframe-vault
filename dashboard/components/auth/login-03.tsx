"use client"

import { useSignIn, useClerk } from "@clerk/nextjs"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Eye, EyeOff, Loader2 } from "lucide-react"
import { toast } from "sonner"

const AFTER_SIGN_IN_URL = "/dashboard"

export function Login03() {
  const { isLoaded, signIn, setActive } = useSignIn()
  const router = useRouter()
  const [code, setCode] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [isLoading, setIsLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isLoaded || !signIn) {
      console.warn("[Login] ⚠️ SignIn is not loaded yet.")
      return
    }

    setIsLoading(true)
    const emailAddress = email.trim()
    const password_ = password

    console.log("[Login] 🚀 Starting sign-in for:", emailAddress)

    try {
      const result = await signIn.create({
        identifier: emailAddress,
        password: password_,
      })

      console.log("[Login] ✅ Result status:", result.status)

      if (result.status === "complete") {
        console.log("[Login] 🎉 Login complete. Setting session:", result.createdSessionId)
        await setActive({ session: result.createdSessionId })
        toast.success("Login successful! Redirecting...")
        router.push(AFTER_SIGN_IN_URL)
        return
      }

      if (result.status === "needs_first_factor") {
        console.log("[Login] 🔍 Needs first factor. Supported factors:", result.supportedFirstFactors)
        const factor = result.supportedFirstFactors?.find(
          (f) => f.strategy === "email_code"
        ) as any

        if (factor) {
          console.log("[Login] 📧 Preparing email code factor...")
          await signIn.prepareFirstFactor({
            strategy: "email_code",
            emailAddressId: factor.emailAddressId,
          })
          toast.info("Verification code sent to your email.")
        } else {
          console.warn("[Login] ⚠️ No email_code factor found.")
          toast.warning("MFA required, but no email code factor available.")
        }
      } else if (result.status === "needs_second_factor") {
        console.log("[Login] 🛡️ Needs second factor. Supported factors:", result.supportedSecondFactors)
        // Automatically prepare the first available second factor
        const factor = result.supportedSecondFactors?.[0] as any
        if (factor) {
          console.log(`[Login] 📧 Preparing second factor: ${factor.strategy}...`)
          await signIn.prepareSecondFactor({
            strategy: factor.strategy,
          })
          toast.info(`Second factor verification required (${factor.strategy}).`)
        } else {
          console.warn("[Login] ⚠️ No supported second factors found.")
          toast.error("MFA required but no factors found.")
        }
      } else {
        console.info("[Login] ℹ️ Unhandled status:", result.status)
        toast.info(`Authentication status: ${result.status}`)
      }
    } catch (err: any) {
      console.error("[Login] ❌ Error during sign-in:", err)
      const msg = err.errors?.[0]?.message || "An error occurred while signing in."
      toast.error(msg)
    } finally {
      setIsLoading(false)
    }
  }

  const handleVerify = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!isLoaded || !signIn) return

    console.log("[Login] 🚀 Verifying code:", code)
    setIsLoading(true)
    try {
      let result;
      if (signIn.status === "needs_first_factor") {
        result = await signIn.attemptFirstFactor({
          strategy: "email_code",
          code,
        })
      } else if (signIn.status === "needs_second_factor") {
        const factor = signIn.supportedSecondFactors?.[0] as any
        result = await signIn.attemptSecondFactor({
          strategy: factor.strategy,
          code,
        })
      } else {
        console.warn("[Login] ⚠️ Attempting verify on unexpected status:", signIn.status)
        toast.error("Invalid verification state.")
        return
      }

      console.log("[Login] ✅ Verification result status:", result.status)

      if (result.status === "complete") {
        console.log("[Login] 🎉 Verification complete. Setting session:", result.createdSessionId)
        await setActive({ session: result.createdSessionId })
        toast.success("Account verified! Redirecting...")
        router.push(AFTER_SIGN_IN_URL)
      } else {
        console.info("[Login] ℹ️ Verification result status (incomplete):", result.status)
        toast.info(`Verification status: ${result.status}`)
      }
    } catch (err: any) {
      console.error("[Login] ❌ Verification error:", err)
      toast.error(err.errors?.[0]?.message || "Invalid verification code.")
    } finally {
      setIsLoading(false)
    }
  }

  const currentStatus = signIn?.status
  if (currentStatus === "needs_first_factor" || currentStatus === "needs_second_factor") {
    const isSecondFactor = currentStatus === "needs_second_factor"
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100 px-4 py-6">
        <div className="w-full max-w-[420px] shrink-0">
          <Card className="w-full rounded-2xl border-0 shadow-xl shadow-slate-200/50 ring-1 ring-slate-200/60">
            <CardHeader className="space-y-1.5 pb-2">
              <CardTitle className="text-xl font-semibold">
                {isSecondFactor ? "Two-step verification" : "Verify your account"}
              </CardTitle>
              <CardDescription>
                {isSecondFactor 
                  ? "Enter the 2-step verification code from your authenticator app or email." 
                  : "Enter the code sent to your email."}
              </CardDescription>
            </CardHeader>
            <CardContent className="w-full px-5 pb-5 pt-1">
              <form onSubmit={handleVerify} className="block w-full space-y-4">
                <div className="block w-full space-y-2">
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
                <div className="flex gap-2 text-sm">
                  {!isSecondFactor && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          console.log("[Login] 📧 resending code...")
                          const factor = signIn.supportedFirstFactors?.find(
                            (f) => f.strategy === "email_code"
                          ) as any
                          if (factor) {
                            await signIn.prepareFirstFactor({
                              strategy: "email_code",
                              emailAddressId: factor.emailAddressId,
                            })
                            toast.success("New code sent!")
                          }
                        } catch (err) {
                          console.error("[Login] ❌ Resend error:", err)
                          toast.error("Failed to resend code.")
                        }
                      }}
                      className="text-primary hover:underline"
                    >
                      Send new code
                    </button>
                  )}
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-gradient-to-br from-slate-50 via-white to-slate-100 px-4 py-6">
      <div className="w-full max-w-[420px] shrink-0">
        <Card className="w-full rounded-2xl border-0 shadow-xl shadow-slate-200/50 ring-1 ring-slate-200/60">
          <CardHeader className="space-y-1.5 pb-2 text-center">
            <CardTitle className="text-2xl font-semibold tracking-tight">Sign in</CardTitle>
            <CardDescription className="text-slate-500">
              Enter your email and password to continue.
            </CardDescription>
          </CardHeader>
          <CardContent className="w-full px-5 pb-5 pt-1">
            <form onSubmit={handleSubmit} className="block w-full space-y-4">
              <div className="block w-full space-y-2">
                <Label htmlFor="email" className="text-slate-700">Email</Label>
                <Input
                  id="email"
                  name="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="person@example.com"
                  autoComplete="email"
                  required
                  className="h-10 w-full px-3"
                />
              </div>
              <div className="block w-full space-y-2">
                <Label htmlFor="password" className="text-slate-700">Password</Label>
                <div className="relative focus-within:z-10">
                  <Input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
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
                      <span>Signing in…</span>
                    </div>
                  ) : (
                    "Sign in"
                  )}
                </Button>
              </div>
            </form>
            <p className="mt-4 text-center text-sm text-slate-500">
              Don&apos;t have an account?{" "}
              <Link href="/sign-up" className="font-medium text-slate-900 underline underline-offset-2 hover:no-underline">
                Sign up
              </Link>
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
