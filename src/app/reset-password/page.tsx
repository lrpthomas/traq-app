'use client'

/**
 * Reset Password Page
 * =============================================================================
 * Request mode: send a reset email.
 * Recovery mode: after the recovery link establishes a session (flag set by the
 * shared auth callback or PASSWORD_RECOVERY), set a new password via auth.updateUser.
 */

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useAuth } from '@/hooks/useAuth'
import {
  browserSessionStorage,
  isPasswordRecoveryPending,
  validateNewPassword,
} from '@/lib/auth/2026-10-20_auth-callback'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { TreeDeciduous, Mail, Lock, Loader2, CheckCircle, ArrowLeft } from 'lucide-react'

const noopSubscribe = () => () => {}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-gray-900 px-4">
      <Card className="w-full max-w-md">{children}</Card>
    </div>
  )
}

function BackToLogin() {
  return (
    <Link href="/login" className="text-sm text-muted-foreground dark:text-gray-400 hover:text-accent">
      <ArrowLeft className="inline mr-1 h-4 w-4" />
      Back to Login
    </Link>
  )
}

export default function ResetPasswordPage() {
  const { resetPassword, updatePassword, session, isLoading: authLoading } = useAuth()
  const recoveryPending = useSyncExternalStore(
    noopSubscribe,
    () => isPasswordRecoveryPending(browserSessionStorage(), session?.user.id),
    () => false,
  )

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [emailSent, setEmailSent] = useState(false)
  const [passwordUpdated, setPasswordUpdated] = useState(false)

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsLoading(true)
    setError(null)
    const { error } = await resetPassword(email)
    if (error) setError(error.message)
    else setEmailSent(true)
    setIsLoading(false)
  }

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault()
    const validationError = validateNewPassword(password, confirmPassword)
    if (validationError) {
      setError(validationError)
      return
    }
    setIsLoading(true)
    setError(null)
    const { error } = await updatePassword(password)
    if (error) setError(error.message)
    else setPasswordUpdated(true)
    setIsLoading(false)
  }

  const errorBox = error && (
    <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-400 px-4 py-3 rounded-lg text-sm">
      {error}
    </div>
  )

  if (passwordUpdated) {
    return (
      <PageShell>
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="bg-green-100 dark:bg-green-900 p-3 rounded-full">
              <CheckCircle className="h-8 w-8 text-accent dark:text-green-400" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold">Password updated</CardTitle>
          <CardDescription className="mt-2">Your new password is active.</CardDescription>
        </CardHeader>
        <CardFooter className="flex justify-center">
          <Link href="/"><Button>Continue</Button></Link>
        </CardFooter>
      </PageShell>
    )
  }

  if (authLoading) {
    return (
      <PageShell>
        <CardContent className="py-10 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-accent mx-auto" />
        </CardContent>
      </PageShell>
    )
  }

  if (recoveryPending && session) {
    return (
      <PageShell>
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="bg-green-100 dark:bg-green-900 p-3 rounded-full">
              <Lock className="h-8 w-8 text-accent dark:text-green-400" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold">Set a new password</CardTitle>
          <CardDescription>Choose a new password for your account</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {errorBox}
          <form onSubmit={handleSetPassword} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-password">New password</Label>
              <Input id="new-password" type="password" autoComplete="new-password" value={password}
                onChange={(e) => setPassword(e.target.value)} required disabled={isLoading} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-new-password">Confirm new password</Label>
              <Input id="confirm-new-password" type="password" autoComplete="new-password" value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)} required disabled={isLoading} />
            </div>
            <Button type="submit" className="w-full" disabled={isLoading}>
              {isLoading ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" />Saving...</>) : 'Update Password'}
            </Button>
          </form>
        </CardContent>
        <CardFooter className="flex justify-center"><BackToLogin /></CardFooter>
      </PageShell>
    )
  }

  if (emailSent) {
    return (
      <PageShell>
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="bg-green-100 dark:bg-green-900 p-3 rounded-full">
              <CheckCircle className="h-8 w-8 text-accent dark:text-green-400" />
            </div>
          </div>
          <CardTitle className="text-2xl font-bold">Check your email</CardTitle>
          <CardDescription className="mt-2">
            We&apos;ve sent a password reset link to <strong>{email}</strong>.
            Open it on this device to set a new password.
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex justify-center">
          <Link href="/login">
            <Button variant="outline">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to Login
            </Button>
          </Link>
        </CardFooter>
      </PageShell>
    )
  }

  return (
    <PageShell>
      <CardHeader className="text-center">
        <div className="flex justify-center mb-4">
          <div className="bg-green-100 dark:bg-green-900 p-3 rounded-full">
            <TreeDeciduous className="h-8 w-8 text-accent dark:text-green-400" />
          </div>
        </div>
        <CardTitle className="text-2xl font-bold">Reset your password</CardTitle>
        <CardDescription>
          {recoveryPending
            ? 'That reset link has expired or was opened elsewhere. Request a new one.'
            : 'Enter your email and we\u2019ll send you a reset link'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {errorBox}
        <form onSubmit={handleRequest} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input id="email" type="email" placeholder="you@example.com" value={email}
                onChange={(e) => setEmail(e.target.value)} className="pl-10" required disabled={isLoading} />
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={isLoading}>
            {isLoading ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" />Sending...</>) : 'Send Reset Link'}
          </Button>
        </form>
      </CardContent>
      <CardFooter className="flex justify-center"><BackToLogin /></CardFooter>
    </PageShell>
  )
}
