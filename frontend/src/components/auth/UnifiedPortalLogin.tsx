'use client';

import { useResetOnChange } from '@/lib/hooks/useResetOnChange';
import React, { Suspense, useEffect, useRef, useState } from 'react';

import Link from '@/components/i18n/LocalizedLink';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, ArrowRight, Building2, Check, CheckCircle2, ChevronDown, Eye, EyeOff, Loader2, LockKeyhole, Mail, ShieldCheck, UserRound } from 'lucide-react';
import { GoogleSignInButton } from '@/components/auth/GoogleSignInButton';
import { GoogleOneTap } from '@/components/auth/GoogleOneTap';
import { verifyAdminPortalLogin, verifyAgencyPortalLogin } from '@/lib/auth/login-guard';
import { LOGIN_PATH, canPortalAccessRedirect, isSafeRedirect, loginUrl, parseLoginPortal, portalForRole, PORTAL_DEFAULT_REDIRECT, type LoginPortal } from '@/lib/auth/login-portals';
import { createClient, isSupabaseConfigured } from '@/lib/supabase/client';
import { USER_ROLES } from '@clickdrive/shared/roles';
import { useTranslation } from '@/lib/i18n/LanguageContext';
import { delocalizeHref, localizeHref } from '@/lib/i18n/routing';
import { interpolate } from '@/lib/i18n/format';
import { LOGIN_FR, type LoginMessages } from '@/lib/i18n/messages/login.fr';
import { RecentRequests } from '@/components/booking/RecentRequests';
import { LoginStyles } from './login-styles';
import { portalCopy, BrandLogo, BrandPanel } from './login-brand';
const MAX_ATTEMPTS = 5;
const LOCK_SECONDS = 30;
const MIN_PASSWORD_LENGTH = 8;

type FieldErrors = {
  name?: string;
  email?: string;
  password?: string;
  passwordConfirmation?: string;
};
type LoginStatus = 'idle' | 'submitting' | 'resetting' | 'success';

/* Logo sur fond clair (le gris de « Drive » manque de contraste sur le panneau graphite) */

function PortalLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t, locale } = useTranslation();
  const portal = parseLoginPortal(searchParams?.get('portal'));
  // Client : langue de la page ; agence et administration : français, comme leurs espaces
  const uiLocale = portal === 'client' ? locale : 'fr';
  const s: LoginMessages = portal === 'client' ? (t.login ?? LOGIN_FR) : LOGIN_FR;
  const isRegistration = portal === 'client' && searchParams?.get('mode') === 'signup';
  const copy = portalCopy(portal, s);

  // Destination après connexion : vérifiée sur le chemin français, puis rendue dans la langue de la page
  const redirectParam = searchParams?.get('redirect');
  const destinationFor = (target: LoginPortal) => {
    const requested = isSafeRedirect(redirectParam) ? delocalizeHref(redirectParam) : null;
    const path = requested && canPortalAccessRedirect(target, requested) ? requested : PORTAL_DEFAULT_REDIRECT[target];
    return localizeHref(path, uiLocale);
  };
  const redirectUrl = destinationFor(portal);

  const emailRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const passwordConfirmationRef = useRef<HTMLInputElement>(null);
  const requestPending = useRef(false);

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [status, setStatus] = useState<LoginStatus>('idle');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [lockUntil, setLockUntil] = useState<number | null>(null);
  const [lockLeft, setLockLeft] = useState(0);

  const busy = status !== 'idle';
  const locked = lockLeft > 0;

  // Changement de portail ou de mode (connexion / inscription) : on repart d'un formulaire propre.
  useResetOnChange([portal, isRegistration], () => {
    setError(null);
    setNotice(null);
    setFieldErrors({});
    setPassword('');
    setPasswordConfirmation('');
    setShowPassword(false);
    setCapsLock(false);
  });

  useResetOnChange([searchParams, s], () => {
    const code = searchParams?.get('error');
    if (code && s.urlErrors[code]) {
      setError(s.urlErrors[code]);
    }
  });

  useEffect(() => {
    if (lockUntil === null) return;
    const update = () => {
      const remaining = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000));
      setLockLeft(remaining);
      if (remaining === 0) {
        setLockUntil(null);
        setError(null);
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [lockUntil]);

  const startCooldown = () => {
    setLockLeft(LOCK_SECONDS);
    setLockUntil(Date.now() + LOCK_SECONDS * 1000);
    setAttempts(0);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (requestPending.current || locked) return;

    setError(null);
    setNotice(null);
    const normalizedEmail = email.trim();
    const nextErrors: FieldErrors = {};
    if (isRegistration && !fullName.trim()) nextErrors.name = s.errName;
    if (!normalizedEmail) nextErrors.email = s.errEmail;
    else if (emailRef.current?.validity.typeMismatch) nextErrors.email = s.errEmailInvalid;
    if (!password) nextErrors.password = s.errPassword;
    else if (isRegistration && password.length < MIN_PASSWORD_LENGTH) {
      nextErrors.password = interpolate(s.errPasswordLength, { min: MIN_PASSWORD_LENGTH });
    }
    if (isRegistration && password !== passwordConfirmation) {
      nextErrors.passwordConfirmation = s.errMismatch;
    }
    setFieldErrors(nextErrors);
    if (nextErrors.name || nextErrors.email || nextErrors.password || nextErrors.passwordConfirmation) {
      (nextErrors.name ? nameRef : nextErrors.email ? emailRef : nextErrors.password ? passwordRef : passwordConfirmationRef).current?.focus();
      return;
    }

    requestPending.current = true;
    setStatus('submitting');
    let authenticated = false;

    try {
      if (!isSupabaseConfigured()) {
        setError(s.errUnavailable);
        return;
      }
      const supabase = createClient();
      if (!supabase) {
        setError(s.errService);
        return;
      }

      const authResult = isRegistration
        ? await supabase.auth.signUp({
          email: normalizedEmail,
          password,
          options: {
            data: { full_name: fullName.trim() },
            emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(localizeHref('/account', uiLocale))}`,
          },
        })
        : await supabase.auth.signInWithPassword({ email: normalizedEmail, password });
      const { data, error: signInError } = authResult;

      if (signInError) {
        if (signInError.status === 429) {
          startCooldown();
          setError(s.errTooMany);
        } else if (signInError.status !== undefined && signInError.status >= 500) {
          setError(s.errService);
        } else {
          const nextAttempts = attempts + 1;
          if (nextAttempts >= MAX_ATTEMPTS) {
            startCooldown();
            setError(s.errAttempts);
          } else {
            setAttempts(nextAttempts);
            setError(isRegistration ? s.errSignup : s.errLogin);
          }
          setPassword('');
          window.requestAnimationFrame(() => passwordRef.current?.focus());
        }
        return;
      }

      if (!data.session || !data.user) {
        if (isRegistration && data.user) {
          setNotice(s.signupNotice);
          setPassword('');
          setPasswordConfirmation('');
          return;
        }
        setError(s.errIncomplete);
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', data.user.id)
        .maybeSingle();
      const role = USER_ROLES.find((candidate) => candidate === profile?.role);
      const authenticatedPortal = role ? portalForRole(role) : null;
      if (profileError || !authenticatedPortal) {
        await supabase.auth.signOut();
        setError(profileError ? s.errRole : s.errNoPortal);
        return;
      }

      if (authenticatedPortal === 'admin') {
        const portalError = await verifyAdminPortalLogin(supabase, data.user.id);
        if (portalError) {
          setError(portalError);
          setPassword('');
          return;
        }
      } else if (authenticatedPortal === 'agency') {
        const portalError = await verifyAgencyPortalLogin(supabase, data.user.id);
        if (portalError) {
          setError(portalError);
          setPassword('');
          return;
        }
      }

      setStatus('success');
      router.replace(destinationFor(authenticatedPortal));
      router.refresh();
      authenticated = true;
    } catch {
      setError(isRegistration ? s.errSignupNetwork : s.errLoginNetwork);
    } finally {
      if (!authenticated) {
        requestPending.current = false;
        setStatus('idle');
      }
    }
  };

  const handleForgotPassword = async () => {
    if (requestPending.current || locked || portal === 'admin') return;
    setError(null);
    setNotice(null);

    const normalizedEmail = email.trim();
    if (!normalizedEmail || emailRef.current?.validity.typeMismatch) {
      setFieldErrors((c) => ({ ...c, email: s.errResetEmail }));
      emailRef.current?.focus();
      return;
    }

    requestPending.current = true;
    setStatus('resetting');
    try {
      const supabase = createClient();
      if (!supabase || !isSupabaseConfigured()) {
        setError(s.errResetUnavailable);
        return;
      }
      const resetReturn = localizeHref(loginUrl(portal), uiLocale);
      await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(resetReturn)}`,
      });
      setNotice(s.resetNotice);
    } catch {
      setError(s.errResetSend);
    } finally {
      requestPending.current = false;
      setStatus('idle');
    }
  };

  const liveMessage =
    status === 'submitting'
      ? isRegistration ? s.liveSignup : s.liveLogin
      : status === 'resetting'
        ? s.liveReset
        : status === 'success'
          ? isRegistration ? s.liveSignupDone : s.liveLoginDone
          : '';

  const passwordDescribedBy = fieldErrors.password
    ? 'cd-err-password'
    : isRegistration
      ? 'cd-password-hint'
      : undefined;

  return (
    <main lang={uiLocale} dir={uiLocale === 'ar' ? 'rtl' : 'ltr'} className={`cd-login`}>
      <LoginStyles />
      {/* Lien d'évitement (la connexion est hors AppShell) : saute le panneau de marque et mène au formulaire */}
      <a href="#cd-access" className="cd-skip">
        {portal === 'client' ? t.common.skipToContent : 'Aller au formulaire de connexion'}
      </a>
      <BrandPanel portal={portal} s={s} />
      <section id="cd-access" className="cd-access" aria-label={s.accessAria}>
        <div className="cd-topbar">
          <BrandLogo s={s} />
          <Link href="/" className="cd-back">
            <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
            <span>{s.back}</span>
          </Link>
        </div>

        {/* Mobile / tablette : rappel compact du message de marque */}
        <div className="cd-mobile-hero" aria-hidden="true">
          <p className="cd-mobile-hero-eyebrow">{copy.eyebrow}</p>
          <p className="cd-mobile-hero-title">
            {copy.title} {copy.titleAccent}
          </p>
        </div>

        <div className="cd-form-content">
          <div className="cd-card">
            {portal !== 'admin' && (
              <nav className="cd-portal-tabs" aria-label={s.accountType}>
                <Link
                  href={loginUrl('client')}
                  className="cd-portal-tab"
                  aria-current={portal === 'client' ? 'page' : undefined}
                >
                  <UserRound aria-hidden="true" />
                  {s.tabClient}
                </Link>
                <Link
                  href={loginUrl('agency')}
                  className="cd-portal-tab"
                  aria-current={portal === 'agency' ? 'page' : undefined}
                >
                  <Building2 aria-hidden="true" />
                  <span>
                    {s.tabAgency}<span className="cd-tab-extra">{s.tabAgencyExtra}</span>
                  </span>
                </Link>
              </nav>
            )}
            {portal === 'admin' && (
              <div className="cd-admin-note">
                <span>
                  <ShieldCheck aria-hidden="true" />
                  {s.adminNote}
                </span>
                <Link href={loginUrl('client')}>{s.clientSpace}</Link>
              </div>
            )}

            <header className="cd-form-header">
              <h1>{isRegistration ? s.signupTitle : s.loginTitle}</h1>
              <p>{isRegistration ? s.signupSubtitle : copy.formSubtitle}</p>
            </header>

            {error && (
              <div role="alert" className="cd-alert">
                <AlertCircle aria-hidden="true" />
                <p>{error}</p>
              </div>
            )}
            {notice && (
              <div role="status" className="cd-notice">
                <CheckCircle2 aria-hidden="true" />
                <p>{notice}</p>
              </div>
            )}

            <form className="cd-form" noValidate onSubmit={handleSubmit} aria-busy={busy}>
              {isRegistration && (
                <div className="cd-field">
                  <label htmlFor="cd-login-name">{s.fullName}</label>
                  <div className="cd-input-wrap">
                    <UserRound aria-hidden="true" className="cd-input-icon" />
                    <input
                      ref={nameRef}
                      id="cd-login-name"
                      type="text"
                      autoComplete="name"
                      required
                      maxLength={120}
                      value={fullName}
                      onChange={(event) => {
                        setFullName(event.target.value);
                        setFieldErrors((current) => ({ ...current, name: undefined }));
                      }}
                      placeholder={s.namePlaceholder}
                      disabled={busy}
                      aria-invalid={Boolean(fieldErrors.name)}
                      aria-describedby={fieldErrors.name ? 'cd-err-name' : undefined}
                      className="cd-input"
                    />
                  </div>
                  {fieldErrors.name && <p id="cd-err-name" className="cd-field-error">{fieldErrors.name}</p>}
                </div>
              )}

              <div className="cd-field">
                <label htmlFor="cd-login-email">{copy.emailLabel}</label>
                <div className="cd-input-wrap">
                  <Mail aria-hidden="true" className="cd-input-icon" />
                  <input
                    ref={emailRef}
                    id="cd-login-email"
                    type="email"
                    inputMode="email"
                    autoCapitalize="none"
                    spellCheck={false}
                    autoComplete={isRegistration ? 'email' : 'username'}
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setFieldErrors((c) => ({ ...c, email: undefined }));
                    }}
                    placeholder={copy.emailPlaceholder}
                    disabled={busy}
                    aria-invalid={Boolean(fieldErrors.email)}
                    aria-describedby={fieldErrors.email ? 'cd-err-email' : undefined}
                    className="cd-input"
                  />
                </div>
                {fieldErrors.email && <p id="cd-err-email" className="cd-field-error">{fieldErrors.email}</p>}
              </div>

              <div className="cd-field">
                {portal !== 'admin' && !isRegistration ? (
                  <div className="cd-label-row">
                    <label htmlFor="cd-login-password">{s.password}</label>
                    <button type="button" className="cd-link-btn" onClick={handleForgotPassword} disabled={busy || locked}>
                      {status === 'resetting' ? s.sending : s.forgot}
                    </button>
                  </div>
                ) : (
                  <label htmlFor="cd-login-password">{s.password}</label>
                )}
                <div className="cd-input-wrap">
                  <LockKeyhole aria-hidden="true" className="cd-input-icon" />
                  <input
                    ref={passwordRef}
                    id="cd-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isRegistration ? 'new-password' : 'current-password'}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setFieldErrors((c) => ({ ...c, password: undefined }));
                    }}
                    onKeyDown={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                    onKeyUp={(e) => setCapsLock(e.getModifierState('CapsLock'))}
                    onBlur={() => setCapsLock(false)}
                    placeholder={s.passwordPlaceholder}
                    disabled={busy}
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={passwordDescribedBy}
                    className="cd-input cd-input-password"
                  />
                  <button
                    type="button"
                    className="cd-toggle-password"
                    onClick={() => setShowPassword((v) => !v)}
                    disabled={busy}
                    aria-controls="cd-login-password"
                    aria-label={showPassword ? s.hidePassword : s.showPassword}
                  >
                    {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  </button>
                </div>
                {fieldErrors.password && <p id="cd-err-password" className="cd-field-error">{fieldErrors.password}</p>}
                {isRegistration && !fieldErrors.password && (
                  <p id="cd-password-hint" className="cd-hint">
                    {interpolate(s.minChars, { min: MIN_PASSWORD_LENGTH })}
                  </p>
                )}
                {capsLock && <p className="cd-caps-hint">{s.capsLock}</p>}
              </div>

              {isRegistration && (
                <div className="cd-field">
                  <label htmlFor="cd-password-confirmation">{s.confirmPassword}</label>
                  <div className="cd-input-wrap">
                    <LockKeyhole aria-hidden="true" className="cd-input-icon" />
                    <input
                      ref={passwordConfirmationRef}
                      id="cd-password-confirmation"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      value={passwordConfirmation}
                      onChange={(event) => {
                        setPasswordConfirmation(event.target.value);
                        setFieldErrors((current) => ({ ...current, passwordConfirmation: undefined }));
                      }}
                      placeholder={s.confirmPlaceholder}
                      disabled={busy}
                      aria-invalid={Boolean(fieldErrors.passwordConfirmation)}
                      aria-describedby={fieldErrors.passwordConfirmation ? 'cd-err-confirmation' : undefined}
                      className="cd-input"
                    />
                  </div>
                  {fieldErrors.passwordConfirmation && (
                    <p id="cd-err-confirmation" className="cd-field-error">{fieldErrors.passwordConfirmation}</p>
                  )}
                </div>
              )}

              <button type="submit" className="cd-submit" disabled={busy || locked} data-success={status === 'success'}>
                {status === 'submitting' ? (
                  <>
                    <Loader2 className="cd-spinner" aria-hidden="true" />
                    {isRegistration ? s.creating : s.connecting}
                  </>
                ) : status === 'success' ? (
                  <>
                    <Check aria-hidden="true" />
                    {isRegistration ? s.created : s.connected}
                  </>
                ) : locked ? (
                  <>{interpolate(s.retryIn, { seconds: lockLeft })}</>
                ) : (
                  <>
                    {isRegistration ? s.createAccount : copy.submitLabel}
                    <ArrowRight aria-hidden="true" className="rtl:rotate-180" />
                  </>
                )}
              </button>
              {locked && <p className="cd-countdown">{s.wait}</p>}
              <p className="cd-sr-only" role="status" aria-live="polite">{liveMessage}</p>
            </form>

            {portal === 'client' && (
              <div className="cd-oauth">
                <div className="cd-oauth-divider">{s.or}</div>
                <GoogleSignInButton variant="light" next={redirectUrl} label={s.google} />
                <GoogleOneTap next={redirectUrl} />
              </div>
            )}

            {portal === 'client' && (
              <p className="cd-join">
                {isRegistration ? s.haveAccount : s.newHere}{' '}
                <Link href={isRegistration ? loginUrl('client') : `${LOGIN_PATH}?portal=client&mode=signup`}>
                  {isRegistration ? s.signIn : s.signUp}
                </Link>
              </p>
            )}

            {/* Demande envoyée sans compte depuis ce navigateur : son suivi, sans se connecter */}
            {portal === 'client' && !isRegistration && <RecentRequests className="mt-5" />}

            {portal === 'agency' && (
              <p className="cd-join">
                {s.notPartner} <Link href="/agency/join">{s.join}</Link>
              </p>
            )}
          </div>

          <div className="cd-trust">
            <ShieldCheck aria-hidden="true" />
            <p>{copy.trust}</p>
          </div>
          <details className="cd-help">
            <summary>
              {s.accessProblem}
              <ChevronDown aria-hidden="true" />
            </summary>
            <p>{copy.help}</p>
          </details>
        </div>

        <p className="cd-access-footer">© {new Date().getFullYear()} ClickDrive · {s.location}</p>
      </section>
    </main>
  );
}

function LoginFallback() {
  return (
    <main className={`cd-login`}>
      <LoginStyles />
      <div className="cd-access" style={{ gridColumn: '1 / -1', minHeight: '100svh' }} aria-hidden="true">
        <div className="cd-form-content">
          <div className="cd-skeleton-label" />
          <div className="cd-skeleton" />
        </div>
      </div>
    </main>
  );
}

export default function UnifiedPortalLogin() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <PortalLoginForm />
    </Suspense>
  );
}