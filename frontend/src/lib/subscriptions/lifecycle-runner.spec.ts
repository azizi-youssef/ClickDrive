import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lifecycle: { applied: true, toPastDue: 1, toCancelled: 0, trialsExpired: 0, toExpired: 0 },
  candidates: [] as unknown[],
  recorded: [] as string[],
  applyFlags: [] as boolean[],
  emails: [] as Array<{ to: unknown; subject: string }>,
  emailStatus: 'sent' as 'sent' | 'skipped' | 'failed',
}));

vi.mock('@/lib/services/subscription.service', () => ({
  subscriptionService: {
    runLifecycle: async (apply: boolean) => {
      mocks.applyFlags.push(apply);
      return { ...mocks.lifecycle, applied: apply };
    },
    reminderCandidates: async () => mocks.candidates,
    recordReminder: async (candidate: { agencyId: string; kind: string }) => {
      mocks.recorded.push(`${candidate.agencyId}:${candidate.kind}`);
    },
  },
}));

vi.mock('@/lib/email/send', () => ({
  contactInbox: () => 'equipe@test.invalid',
  sendEmail: async (message: { to: unknown; subject: string }) => {
    mocks.emails.push({ to: message.to, subject: message.subject });
    if (mocks.emailStatus === 'sent') return { status: 'sent', id: 'e1' };
    if (mocks.emailStatus === 'skipped') return { status: 'skipped', reason: 'not_configured' };
    return { status: 'failed', error: 'x' };
  },
}));

import { runSubscriptionLifecycle } from './lifecycle-runner';

const candidate = {
  agencyId: 'a1',
  agencyName: 'Agence Test',
  agencyEmail: 'agence@test.invalid',
  planName: 'Pro',
  amount: 400,
  billingCycleEnd: '2026-12-10',
  status: 'ACTIVE',
  kind: 'DUE_SOON_7',
  daysLeft: 7,
};

beforeEach(() => {
  mocks.candidates = [candidate];
  mocks.recorded = [];
  mocks.applyFlags = [];
  mocks.emails = [];
  mocks.emailStatus = 'sent';
});

describe('runSubscriptionLifecycle', () => {
  it('simulation : rien n’est appliqué, aucun e-mail, aucune relance journalisée', async () => {
    const report = await runSubscriptionLifecycle({ enabled: false, appUrl: 'https://clickdrive.ma' });
    expect(mocks.applyFlags).toEqual([false]);
    expect(report).toMatchObject({ enabled: false, remindersDue: 1, remindersSent: 0 });
    expect(mocks.emails).toEqual([]);
    expect(mocks.recorded).toEqual([]);
  });

  it('activé : relance envoyée, journalisée une fois, récapitulatif à l’équipe', async () => {
    const report = await runSubscriptionLifecycle({ enabled: true, appUrl: 'https://clickdrive.ma' });
    expect(mocks.applyFlags).toEqual([true]);
    expect(report).toMatchObject({ remindersSent: 1, failures: 0 });
    expect(mocks.recorded).toEqual(['a1:DUE_SOON_7']);
    expect(mocks.emails.map((e) => e.to)).toEqual(['agence@test.invalid', 'equipe@test.invalid']);
  });

  it('e-mail non configuré : relance non journalisée, retentée au prochain passage', async () => {
    mocks.emailStatus = 'skipped';
    const report = await runSubscriptionLifecycle({ enabled: true, appUrl: 'https://clickdrive.ma' });
    expect(report).toMatchObject({ remindersSent: 0, remindersSkipped: 1 });
    expect(mocks.recorded).toEqual([]);
  });

  it('échec d’envoi : compté, jamais journalisé', async () => {
    mocks.emailStatus = 'failed';
    const report = await runSubscriptionLifecycle({ enabled: true, appUrl: 'https://clickdrive.ma' });
    expect(report.failures).toBe(1);
    expect(mocks.recorded).toEqual([]);
  });
});
