
export const loginStyles = `
  .cd-login {
    /* Alias locaux des jetons du design system (src/app/globals.css) */
    --cd-graphite: var(--color-ink);
    --cd-red: var(--color-brand);
    --cd-red-hover: var(--color-action-hover);
    --cd-bg: var(--color-canvas);
    --cd-surface: var(--color-surface);
    --cd-text: var(--color-ink);
    --cd-muted: #5B6474;
    --cd-subtle: var(--color-ink-secondary);
    --cd-action: var(--color-action);
    --cd-line: var(--color-line);
    --cd-field: var(--color-canvas);
    color-scheme: light;
    display: grid;
    grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
    min-height: 100vh;
    min-height: 100svh;
    width: 100%;
    background: var(--cd-bg);
    color: var(--cd-text);
    font-family: var(--font-sans), 'Plus Jakarta Sans', Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .cd-login, .cd-login * { box-sizing: border-box; }
  .cd-login :where(h1, h2, p) { margin: 0; }
  .cd-login :where(a) { color: inherit; text-decoration: none; }
  .cd-login :where(button, input) { font: inherit; }
  .cd-login :where(button) { cursor: pointer; }
  .cd-login svg { display: block; flex-shrink: 0; }
  .cd-login :is(a, button, summary):focus-visible {
    outline: 2px solid var(--cd-red);
    outline-offset: 3px;
    border-radius: 8px;
  }

  /* ── Panneau de marque (graphite) ───────────────────────────── */
  .cd-brand {
    position: relative;
    isolation: isolate;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    padding: clamp(32px, 4vw, 56px);
    background: var(--cd-graphite);
    color: #fff;
  }
  .cd-brand::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    background-image: linear-gradient(rgba(255,255,255,.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,255,255,.05) 1px, transparent 1px);
    background-size: 56px 56px;
    mask-image: radial-gradient(ellipse at 30% 40%, #000 20%, transparent 75%);
    pointer-events: none;
  }
  .cd-brand::after {
    content: '';
    position: absolute;
    z-index: -1;
    right: -140px;
    bottom: -160px;
    width: 460px;
    height: 460px;
    border-radius: 50%;
    background: rgba(230,57,70,.28);
    filter: blur(110px);
    pointer-events: none;
  }
  .cd-road-art {
    position: absolute;
    z-index: -1;
    right: -105px;
    bottom: -100px;
    width: min(920px, 145%);
    height: auto;
    pointer-events: none;
  }
  .cd-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .2em;
    text-transform: uppercase;
    color: #FF6B76;
  }
  .cd-eyebrow::before { content: ''; width: 26px; height: 1px; background: currentColor; }
  .cd-hero {
    display: flex;
    flex: 1;
    flex-direction: column;
    justify-content: center;
    padding: 48px 0;
  }
  .cd-hero-title {
    margin-top: 22px;
    max-width: 520px;
    font-size: clamp(40px, 4vw, 62px);
    line-height: 1.04;
    font-weight: 800;
    letter-spacing: -.035em;
  }
  .cd-hero-copy {
    max-width: 400px;
    margin-top: 22px;
    color: #B7BECB;
    font-size: 16px;
    line-height: 1.75;
  }
  .cd-features {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
    max-width: 460px;
    margin-top: 36px;
  }
  .cd-feature {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    border: 1px solid rgba(255,255,255,.1);
    border-radius: 16px;
    background: rgba(255,255,255,.04);
    color: #E6E9EF;
    font-size: 13px;
    font-weight: 700;
  }
  .cd-feature svg {
    width: 34px;
    height: 34px;
    padding: 8px;
    border-radius: 10px;
    background: rgba(230,57,70,.16);
    color: #FF6B76;
  }
  .cd-brand-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    padding-top: 20px;
    border-top: 1px solid rgba(255,255,255,.1);
    font-size: 12px;
    color: #8F98A8;
  }
  .cd-location { display: inline-flex; align-items: center; gap: 7px; }
  .cd-location svg { width: 14px; height: 14px; color: #FF6B76; }

  /* ── Colonne formulaire (claire) ────────────────────────────── */
  .cd-access {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 24px clamp(20px, 4vw, 64px) 20px;
  }
  .cd-topbar { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  .cd-logo { display: inline-flex; align-items: center; }
  .cd-logo img { display: block; width: 168px; height: auto; }
  .cd-back {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 14px;
    border: 1px solid var(--cd-line);
    border-radius: 12px;
    background: var(--cd-surface);
    color: var(--cd-muted);
    font-size: 13px;
    font-weight: 600;
    transition: color .2s ease, border-color .2s ease;
  }
  .cd-back svg { width: 16px; height: 16px; transition: transform .2s ease; }
  .cd-back:hover { color: var(--cd-text); border-color: #C9CED6; }
  .cd-back:hover svg { transform: translateX(-3px); }
  .cd-form-content {
    width: 100%;
    max-width: 460px;
    margin: auto;
    padding: 36px 0 28px;
  }
  .cd-card {
    padding: clamp(24px, 3vw, 36px);
    border: 1px solid var(--cd-line);
    border-radius: 24px;
    background: var(--cd-surface);
    box-shadow: 0 1px 2px rgba(11,18,32,.04), 0 24px 60px -32px rgba(11,18,32,.28);
  }

  /* Sélecteur de portail */
  .cd-portal-tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    margin-bottom: 26px;
    padding: 4px;
    border-radius: 14px;
    background: var(--cd-field);
  }
  .cd-portal-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 42px;
    border-radius: 10px;
    color: var(--cd-muted);
    font-size: 13px;
    font-weight: 700;
    transition: background .2s ease, color .2s ease;
  }
  .cd-portal-tab svg { width: 16px; height: 16px; }
  .cd-portal-tab:hover { color: var(--cd-text); }
  .cd-portal-tab[aria-current='page'] {
    background: var(--cd-surface);
    color: var(--cd-text);
    box-shadow: 0 1px 3px rgba(11,18,32,.1);
  }
  .cd-portal-tab[aria-current='page'] svg { color: var(--cd-red); }
  .cd-admin-note {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 24px;
    padding: 12px 14px;
    border-radius: 12px;
    background: var(--cd-graphite);
    color: #C3C9D4;
    font-size: 12px;
  }
  .cd-admin-note > span { display: inline-flex; align-items: center; gap: 8px; color: #fff; font-weight: 700; }
  .cd-admin-note svg { width: 16px; height: 16px; color: #FF6B76; }
  .cd-admin-note a { display: inline-flex; align-items: center; min-height: 24px; color: #FF9CA5; font-weight: 700; }

  .cd-form-header { margin-bottom: 24px; }
  .cd-form-header h1 {
    font-size: clamp(28px, 2.6vw, 34px);
    font-weight: 800;
    letter-spacing: -.03em;
    line-height: 1.15;
  }
  .cd-form-header p { margin-top: 8px; color: var(--cd-muted); font-size: 14px; line-height: 1.65; }

  .cd-form { display: grid; gap: 18px; }
  .cd-field label { display: block; margin-bottom: 8px; color: var(--cd-text); font-size: 13px; font-weight: 700; }
  .cd-label-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
  .cd-label-row label { margin-bottom: 0; }
  .cd-link-btn {
    min-height: 32px;
    padding: 0;
    border: 0;
    background: none;
    color: var(--cd-action);
    font-size: 12px;
    font-weight: 700;
  }
  .cd-link-btn:hover:not(:disabled) { text-decoration: underline; }
  .cd-link-btn:disabled { cursor: not-allowed; opacity: .55; }
  .cd-input-wrap { position: relative; }
  .cd-input-icon {
    position: absolute;
    top: 50%;
    left: 16px;
    width: 18px;
    height: 18px;
    transform: translateY(-50%);
    color: var(--cd-subtle);
    pointer-events: none;
    transition: color .2s ease;
  }
  .cd-input {
    display: block;
    width: 100%;
    height: 52px;
    padding: 0 16px 0 46px;
    border: 1px solid var(--cd-line);
    border-radius: 12px;
    background: var(--cd-field);
    color: var(--cd-text);
    font-size: 16px;
    font-weight: 500;
    outline: 2px solid transparent;
    transition: border-color .2s ease, background .2s ease, box-shadow .2s ease;
  }
  .cd-input::placeholder { color: var(--cd-subtle); opacity: 1; font-weight: 400; }
  .cd-input:hover:not(:disabled) { border-color: #C9CED6; }
  .cd-input:focus {
    border-color: var(--cd-graphite);
    background: var(--cd-surface);
    box-shadow: 0 0 0 4px rgba(11,18,32,.08);
  }
  .cd-input:-webkit-autofill,
  .cd-input:-webkit-autofill:hover,
  .cd-input:-webkit-autofill:focus {
    -webkit-text-fill-color: var(--cd-text);
    -webkit-box-shadow: 0 0 0 1000px #EEF2F8 inset;
    transition: background-color 9999s ease-out 0s;
  }
  .cd-input-wrap:focus-within .cd-input-icon { color: var(--cd-graphite); }
  .cd-input[aria-invalid='true'] { border-color: var(--cd-red); background: #FFF6F7; }
  .cd-input:disabled { opacity: .6; cursor: not-allowed; }
  .cd-input-password { padding-right: 54px; }
  .cd-toggle-password {
    position: absolute;
    top: 4px;
    right: 4px;
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: var(--cd-subtle);
    transition: color .2s ease, background .2s ease;
  }
  .cd-toggle-password:hover:not(:disabled) { color: var(--cd-text); background: rgba(11,18,32,.05); }
  .cd-toggle-password svg { width: 18px; height: 18px; }
  .cd-field-error, .cd-caps-hint, .cd-hint { margin-top: 7px; font-size: 12px; line-height: 1.55; }
  .cd-field-error { color: #C1121F; font-weight: 600; }
  .cd-caps-hint { color: #A15C07; font-weight: 600; }
  .cd-hint { color: var(--cd-muted); }
  .cd-alert, .cd-notice {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 20px;
    padding: 12px 14px;
    border-radius: 12px;
    font-size: 13px;
    line-height: 1.55;
  }
  .cd-alert { border: 1px solid #F8C9CD; background: #FFF4F5; color: #9B1C26; }
  .cd-notice { border: 1px solid #BFE8D3; background: #F0FBF5; color: #17603F; }
  .cd-alert svg, .cd-notice svg { width: 17px; height: 17px; margin-top: 1px; }
  .cd-submit {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    width: 100%;
    min-height: 52px;
    margin-top: 4px;
    padding: 12px 18px;
    border: 0;
    border-radius: 12px;
    background: var(--cd-action);
    color: #fff;
    font-size: 15px;
    font-weight: 700;
    box-shadow: 0 14px 28px -14px rgba(230,57,70,.75);
    transition: background .2s ease, transform .1s ease;
  }
  .cd-submit svg { width: 18px; height: 18px; transition: transform .2s ease; }
  .cd-submit:hover:not(:disabled) { background: var(--cd-red-hover); }
  .cd-submit:hover:not(:disabled) svg:last-child { transform: translateX(3px); }
  .cd-submit:active:not(:disabled) { transform: translateY(1px); }
  .cd-submit:disabled { cursor: not-allowed; opacity: .65; box-shadow: none; }
  .cd-submit[data-success='true'] { background: #1F7A4D; opacity: 1; }
  .cd-spinner { animation: cd-spin .8s linear infinite; }
  .cd-countdown { color: var(--cd-muted); font-size: 12px; text-align: center; }
  .cd-oauth { margin-top: 20px; display: grid; gap: 14px; }
  .cd-oauth-divider {
    display: flex;
    align-items: center;
    gap: 12px;
    color: var(--cd-subtle);
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .12em;
  }
  .cd-oauth-divider::before, .cd-oauth-divider::after { content: ''; flex: 1; height: 1px; background: var(--cd-line); }
  .cd-join { margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--cd-line); text-align: center; font-size: 13px; color: var(--cd-muted); }
  .cd-join a { display: inline-flex; min-height: 32px; align-items: center; color: var(--cd-action); font-weight: 700; }
  .cd-join a:hover { text-decoration: underline; }
  .cd-trust {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-top: 20px;
    padding: 0 4px;
    color: var(--cd-muted);
    font-size: 12px;
    line-height: 1.6;
  }
  .cd-trust svg { width: 16px; height: 16px; margin-top: 1px; color: #1F7A4D; }
  .cd-help { margin-top: 4px; padding: 0 4px; color: var(--cd-muted); font-size: 12px; line-height: 1.7; }
  .cd-help summary { display: inline-flex; align-items: center; gap: 5px; min-height: 44px; font-weight: 700; color: var(--cd-text); cursor: pointer; list-style: none; }
  .cd-help summary::-webkit-details-marker { display: none; }
  .cd-help summary svg { width: 14px; height: 14px; transition: transform .2s ease; }
  .cd-help[open] summary svg { transform: rotate(180deg); }
  .cd-access-footer { color: var(--cd-subtle); font-size: 11px; text-align: center; }
  .cd-mobile-hero { display: none; }
  .cd-skeleton { height: 52px; border: 1px solid var(--cd-line); border-radius: 12px; background: var(--cd-surface); }
  .cd-skeleton-label { height: 12px; width: 94px; margin-bottom: 12px; border-radius: 4px; background: var(--cd-line); }
  .cd-skip { position: absolute; z-index: 100; inset-inline-start: 16px; top: 16px; padding: 12px 16px; border-radius: 12px; background: #0B1220; color: #fff; font-size: 14px; font-weight: 700; transform: translateY(-200%); }
  .cd-skip:focus-visible { transform: none; outline: 2px solid #FF6B76; outline-offset: 2px; }
  .cd-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
  @keyframes cd-spin { to { transform: rotate(360deg); } }

  /* RTL : icônes et bouton d'affichage du mot de passe côté début/fin logique */
  [dir='rtl'] .cd-input-icon { left: auto; right: 16px; }
  [dir='rtl'] .cd-input { padding: 0 46px 0 16px; }
  [dir='rtl'] .cd-input-password { padding-left: 54px; }
  [dir='rtl'] .cd-toggle-password { right: auto; left: 4px; }
  [dir='rtl'] .cd-back svg, [dir='rtl'] .cd-submit svg:last-child { transform: scaleX(-1); }

  /* ── Tablette & mobile : une seule colonne, bandeau de marque compact ── */
  @media (max-width: 959px) {
    .cd-login { display: block; }
    .cd-brand { display: none; }
    .cd-access { min-height: 100svh; padding: 16px 20px 20px; }
    .cd-mobile-hero {
      display: block;
      width: 100%;
      max-width: 520px;
      margin: 18px auto 0;
      padding: 22px 22px 50px;
      border-radius: 22px;
      background: var(--cd-graphite) radial-gradient(circle at 100% 0%, rgba(230,57,70,.35), transparent 55%);
      color: #fff;
    }
    .cd-mobile-hero-eyebrow { font-size: 11px; font-weight: 700; letter-spacing: .18em; text-transform: uppercase; color: #FF6B76; }
    .cd-mobile-hero-title { margin-top: 8px; font-size: 24px; font-weight: 800; line-height: 1.2; letter-spacing: -.02em; }
    .cd-form-content { max-width: 520px; margin: -30px auto 0; padding-top: 0; }
  }
  @media (max-width: 400px) {
    .cd-access { padding-inline: 14px; }
    .cd-card { padding: 22px 18px; border-radius: 20px; }
    .cd-logo img { width: 140px; }
    .cd-tab-extra { display: none; }
    /* Libellé masqué à l'écran mais conservé pour les lecteurs d'écran : le lien « Retour » ne reste pas sans nom */
    .cd-back span { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .cd-back { position: relative; padding: 0 12px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .cd-spinner { animation-duration: 1.8s; }
    .cd-back svg, .cd-submit svg, .cd-help summary svg { transition: none; }
    .cd-back:hover svg, .cd-submit:hover:not(:disabled) svg:last-child { transform: none; }
  }
`;

export function LoginStyles() {
  return <style dangerouslySetInnerHTML={{ __html: loginStyles }} />;
}
