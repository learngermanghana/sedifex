import BusinessHome from './BusinessHome'
import React, { useEffect, useMemo, useState } from 'react'
import type { User } from 'firebase/auth'
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendEmailVerification,
} from 'firebase/auth'
import { FirebaseError } from 'firebase/app'
import { Link, useLocation } from 'react-router-dom'
import '../App.css'
import './Signup.css'
import { useToast } from '../components/ToastProvider'
import { persistSession } from '../controllers/sessionController'
import {
  initializeStore,
  resolveStoreAccess,
  type ResolveStoreAccessResult,
  type SignupRoleOption,
  extractCallableErrorMessage,
  INACTIVE_WORKSPACE_MESSAGE,
} from '../controllers/accessController'
import { auth } from '../firebase'
import { setOnboardingStatus } from '../utils/onboarding'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PASSWORD_MIN_LENGTH = 8

type AuthMode = 'login' | 'signup'
type StatusTone = 'idle' | 'loading' | 'success' | 'error'

type StatusState = { tone: StatusTone; message: string }
type PasswordStrength = { isLongEnough: boolean; hasUppercase: boolean; hasLowercase: boolean; hasNumber: boolean; hasSymbol: boolean }

function evaluatePasswordStrength(password: string): PasswordStrength { return { isLongEnough: password.length >= PASSWORD_MIN_LENGTH, hasUppercase: /[A-Z]/.test(password), hasLowercase: /[a-z]/.test(password), hasNumber: /\d/.test(password), hasSymbol: /[^A-Za-z0-9]/.test(password) } }
function getLoginValidationError(email: string, password: string): string | null { if (!email) return 'Enter your email.'; if (!EMAIL_PATTERN.test(email)) return 'Enter a valid email address.'; if (!password) return 'Enter your password.'; return null }

function getErrorMessage(error: unknown): string {
  if (error instanceof FirebaseError) {
    switch (error.code || '') {
      case 'auth/invalid-login-credentials': case 'auth/invalid-credential': case 'auth/wrong-password': case 'auth/user-not-found': return 'Incorrect email or password.'
      case 'auth/user-disabled': return 'This account has been disabled. Please contact support to restore access.'
      case 'auth/invalid-email': return 'Enter a valid email address.'
      case 'auth/missing-email': return 'Enter your email to continue.'
      case 'auth/too-many-requests': return 'Too many attempts. Please wait a moment and try again.'
      case 'auth/network-request-failed': return 'Network error. Please check your connection and try again.'
      case 'auth/email-already-in-use': return 'An account already exists with this email.'
      case 'auth/operation-not-allowed': return 'Email and password sign-in is currently unavailable. Please contact support.'
      case 'auth/missing-password': return 'Enter your password to continue.'
      case 'auth/weak-password': return 'Please choose a stronger password.'
      case 'functions/permission-denied': return extractCallableErrorMessage(error) ?? INACTIVE_WORKSPACE_MESSAGE
      default: return (error as any).message || 'Something went wrong. Please try again.'
    }
  }
  if (error instanceof Error) return error.message || 'Something went wrong. Please try again.'
  if (typeof error === 'string') return error
  return 'Something went wrong. Please try again.'
}
function getAuthErrorMessage(error: unknown, mode: AuthMode): string { const message = getErrorMessage(error); if (mode === 'signup' && message === 'An account already exists with this email.') return 'An account already exists with this email. Try logging in instead or use another email to sign up.'; return message }

export default function AuthPage() {
  const location = useLocation()
  const [showAuth, setShowAuth] = useState(false)
  const [mode, setMode] = useState<AuthMode>(() => new URLSearchParams(location.search).get('auth') === 'signup' ? 'signup' : 'login')
  const showHome = location.pathname === '/' && !new URLSearchParams(location.search).has('auth') && new URLSearchParams(location.search).get('source') !== 'pwa' && !showAuth
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isPasswordVisible, setIsPasswordVisible] = useState(false)
  const [confirmPassword, setConfirmPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [status, setStatus] = useState<StatusState>({ tone: 'idle', message: '' })
  const { publish } = useToast()

  const isLoading = status.tone === 'loading'
  const normalizedEmail = email.trim()
  const normalizedPassword = password.trim()
  const normalizedConfirmPassword = confirmPassword.trim()

  const passwordStrength = evaluatePasswordStrength(normalizedPassword)
  const passwordChecklist = useMemo(() => [
    { id: 'length', label: `At least ${PASSWORD_MIN_LENGTH} characters`, passed: passwordStrength.isLongEnough },
    { id: 'uppercase', label: 'Includes an uppercase letter', passed: passwordStrength.hasUppercase },
    { id: 'lowercase', label: 'Includes a lowercase letter', passed: passwordStrength.hasLowercase },
    { id: 'number', label: 'Includes a number', passed: passwordStrength.hasNumber },
    { id: 'symbol', label: 'Includes a symbol', passed: passwordStrength.hasSymbol },
  ] as const, [passwordStrength])
  const doesPasswordMeetAllChecks = passwordChecklist.every(item => item.passed)
  const isSignupFormValid = EMAIL_PATTERN.test(normalizedEmail) && normalizedPassword.length > 0 && doesPasswordMeetAllChecks && normalizedPassword === normalizedConfirmPassword && fullName.trim().length > 0
  const isLoginFormValid = EMAIL_PATTERN.test(normalizedEmail) && normalizedPassword.length > 0
  const isSubmitDisabled = isLoading || (mode === 'login' ? !isLoginFormValid : !isSignupFormValid)

  useEffect(() => { document.title = showHome ? 'Sedifex — Inventory, Bookings, Website Integration & Payments' : mode === 'login' ? 'Sedifex — Log in' : 'Sedifex — Sign up free' }, [mode, showHome])
  useEffect(() => { if (status.message && (status.tone === 'success' || status.tone === 'error')) publish({ tone: status.tone, message: status.message }) }, [publish, status.message, status.tone])

  function handleModeChange(nextMode: AuthMode) {
    setMode(nextMode)
    setStatus({ tone: 'idle', message: '' })
    setConfirmPassword('')
    setFullName('')
  }


  const completeLogin = async (nextUser: User) => {
    await persistSession(nextUser)
    try { const resolution = await resolveStoreAccess(); await persistSession(nextUser, { storeId: resolution.storeId, workspaceSlug: resolution.workspaceSlug, role: resolution.role }) } catch (error) { setStatus({ tone: 'error', message: getAuthErrorMessage(error, 'login') }); return false }
    return true
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (isLoading) return
    const sanitizedEmail = email.trim()
    const sanitizedPassword = password.trim()
    const sanitizedConfirmPassword = confirmPassword.trim()
    const sanitizedFullName = fullName.trim()

    const validationError = mode === 'login' ? getLoginValidationError(sanitizedEmail, sanitizedPassword) : null
    if (validationError) { setStatus({ tone: 'error', message: validationError }); return }
    if (mode === 'signup') {
      if (!EMAIL_PATTERN.test(sanitizedEmail) || !sanitizedFullName) { setStatus({ tone: 'error', message: 'Enter your name and a valid email address.' }); return }
      if (!doesPasswordMeetAllChecks) { setStatus({ tone: 'error', message: 'Use a stronger password with uppercase, lowercase, number, and symbol.' }); return }
      if (sanitizedPassword !== sanitizedConfirmPassword) { setStatus({ tone: 'error', message: 'Passwords do not match. Please re-enter them.' }); return }
    }

    setStatus({ tone: 'loading', message: mode === 'login' ? 'Signing you in…' : 'Creating your free account…' })

    try {
      if (mode === 'login') {
        const { user } = await signInWithEmailAndPassword(auth, sanitizedEmail, sanitizedPassword)
        const didCompleteLogin = await completeLogin(user)
        if (!didCompleteLogin) return
      } else {
        const { user } = await createUserWithEmailAndPassword(auth, sanitizedEmail, sanitizedPassword)
        await persistSession(user)
        let initializedStoreId: string | undefined
        const signupRoleForWorkspace: SignupRoleOption = 'owner'
        try {
          const initialization = await initializeStore({ firstSignupEmail: sanitizedEmail.toLowerCase(), ownerName: sanitizedFullName, signupRole: signupRoleForWorkspace }, null)
          initializedStoreId = initialization.storeId
        } catch (error) { setStatus({ tone: 'error', message: getAuthErrorMessage(error, 'signup') }); await cleanupFailedSignup(); return }

        let resolution: ResolveStoreAccessResult
        try { resolution = await resolveStoreAccess(initializedStoreId) } catch (error) { setStatus({ tone: 'error', message: getAuthErrorMessage(error, 'signup') }); await cleanupFailedSignup(); return }
        await persistSession(user, { storeId: resolution.storeId, workspaceSlug: resolution.workspaceSlug, role: resolution.role })


        try { await user.getIdToken(true); await sendEmailVerification(user, { url: `${window.location.origin}/verify-email`, handleCodeInApp: true }) } catch (error) { console.warn('[auth] Verification setup failed', error) }
        setOnboardingStatus(user.uid, 'pending')
        setMode('login')
      }

      setStatus({ tone: 'success', message: mode === 'login' ? 'Welcome back! Redirecting…' : 'Free account created. Confirm your email, then sign in.' })
      setPassword(''); setConfirmPassword(''); setFullName('')
    } catch (error) { setStatus({ tone: 'error', message: getAuthErrorMessage(error, mode) }) }
  }

  async function handleGoogleSignIn() {
    if (mode !== 'login' || isLoading) return
    setStatus({ tone: 'loading', message: 'Connecting to Google…' })
    try { const provider = new GoogleAuthProvider(); provider.setCustomParameters({ prompt: 'select_account' }); const { user } = await signInWithPopup(auth, provider); const didCompleteLogin = await completeLogin(user); if (!didCompleteLogin) return; setStatus({ tone: 'success', message: 'Welcome back! Redirecting…' }) } catch (error) { setStatus({ tone: 'error', message: getAuthErrorMessage(error, 'login') }) }
  }

  const formTitle = mode === 'login' ? 'Log in to your workspace' : 'Create your free workspace'
  const formSubtitle = mode === 'login'
    ? 'Access your Sedifex dashboard, sales, customers, bookings, reports, website tools, and growth features.'
    : 'Create your account first. We’ll guide you through your business setup next.'

  if (showHome) return <BusinessHome onLogin={() => {handleModeChange("login");setShowAuth(true);window.scrollTo(0,0)}} onSignup={() => {handleModeChange("signup");setShowAuth(true);window.scrollTo(0,0)}} />

  return (
    <main className="app" style={{ minHeight: '100dvh' }}>
      <div className="app__layout">
        <div className="app__card">
          <Link to="/" onClick={() => setShowAuth(false)} className="form__link">← Sedifex home</Link>
          <div className="app__brand"><span className="app__logo">Sx</span><div><h1 className="app__title">Sedifex</h1><p className="app__tagline">A business operating system for <span className="app__highlight">growing businesses in Africa and beyond.</span></p><p className="app__trial-note">Manage operations, publish connected websites, accept payments, and grow with automation tools — all from one workspace.</p></div></div>
          <a href="/help.html" className="form__link">Help with signup and setup</a>
          <div className="app__auth-heading"><h2>{formTitle}</h2><p>{formSubtitle}</p></div>
          <div className="app__mode-toggle" role="tablist" aria-label="Authentication mode"><button className={`app__mode-button${mode === 'login' ? ' is-active' : ''}`} role="tab" aria-selected={mode === 'login'} onClick={() => handleModeChange('login')} type="button" disabled={isLoading}>Log in</button><button className={`app__mode-button${mode === 'signup' ? ' is-active' : ''}`} role="tab" aria-selected={mode === 'signup'} onClick={() => handleModeChange('signup')} type="button" disabled={isLoading}>Sign up free</button></div>
          <p className="app__auth-switch">{mode === 'login' ? 'New to Sedifex?' : 'Already have an account?'} <button type="button" onClick={() => handleModeChange(mode === 'login' ? 'signup' : 'login')} disabled={isLoading}>{mode === 'login' ? 'Create a free account' : 'Log in instead'}</button></p>
          <form className={`form${mode === 'signup' ? ' form--signup' : ''}`} onSubmit={handleSubmit} aria-label={mode === 'login' ? 'Log in form' : 'Sign up form'}>
            <div className="form__field"><label htmlFor="email">Email</label><input id="email" value={email} onChange={event => setEmail(event.target.value)} onBlur={() => setEmail(current => current.trim())} type="email" autoComplete="email" placeholder="you@company.com" required disabled={isLoading} /><p className="form__hint">{mode === 'signup' ? 'We will send a verification link to this address.' : 'Enter the email you use for work.'}</p></div>
            {mode === 'signup' && <div className="form__field"><label htmlFor="full-name">Full name</label><input id="full-name" value={fullName} onChange={event => setFullName(event.target.value)} type="text" autoComplete="name" placeholder="Your name" required disabled={isLoading} /></div>}
            <div className="form__field"><label htmlFor="password">Password</label><input id="password" value={password} onChange={event => setPassword(event.target.value)} type={mode === 'login' && isPasswordVisible ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} placeholder="Use a strong password" required disabled={isLoading} />{mode === 'login' && <label className="form__hint" style={{ display: 'inline-flex', gap: 8 }}><input type="checkbox" checked={isPasswordVisible} onChange={event => setIsPasswordVisible(event.target.checked)} disabled={isLoading} />Show password</label>}{mode === 'signup' && <ul className="form__hint-list">{passwordChecklist.map(item => <li key={item.id} data-complete={item.passed}><span className={`form__hint-indicator${item.passed ? ' is-valid' : ''}`}>{item.passed ? '✓' : '•'}</span>{item.label}</li>)}</ul>}{mode === 'login' && <p className="form__hint">Forgot your password? <Link to="/reset-password" className="form__link">Reset it.</Link></p>}</div>
            {mode === 'signup' && <div className="form__field"><label htmlFor="confirm-password">Confirm password</label><input id="confirm-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} type="password" autoComplete="new-password" placeholder="Re-enter your password" required disabled={isLoading} /></div>}
            {mode === 'signup' && <p className="form__hint" style={{ marginTop: 8 }}>You are creating a free Sedifex workspace and will be the owner.</p>}
            <button className="primary-button" type="submit" disabled={isSubmitDisabled}>{isLoading ? (mode === 'login' ? 'Signing in…' : 'Creating free account…') : mode === 'login' ? 'Log in' : 'Create free account'}</button>
            {mode === 'login' && <button className="secondary-button" type="button" onClick={handleGoogleSignIn} disabled={isLoading}>Continue with Google</button>}
          </form>
          {status.tone !== 'idle' && status.message && <p className={`status status--${status.tone}`} role={status.tone === 'error' ? 'alert' : 'status'}>{status.message}</p>}
        </div>
      </div>
    </main>
  )
}

async function cleanupFailedSignup() { try { await auth.signOut() } catch (error) { console.warn('[signup] Unable to sign out after rejected signup', error) } }
