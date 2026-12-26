import type { Translate } from './i18n';

/** Shared presentation mapping for provider-gate refusals on both Studio generation surfaces. */
export function providerGenerationRefusalCopy(reason: string | null, t: Translate): string {
  if (reason === 'network_provider_policy_disabled' || reason === 'billable_action_policy_disabled')
    return t('create.policyOff');
  if (reason === 'provider_project_not_linked') return t('generation.linkRequired');
  if (reason?.startsWith('provider_not_ready:'))
    return t('provider.notReady', { reason: reason.slice('provider_not_ready:'.length) });
  if (reason?.startsWith('model:'))
    return t('provider.modelUnsupported', { model: reason.slice('model:'.length) });
  if (reason === 'provider_capability_unsupported') return t('provider.capabilityUnsupported');
  if (
    reason?.startsWith('aspect_ratio:') ||
    reason?.startsWith('duration:') ||
    reason?.startsWith('resolution:') ||
    reason?.startsWith('batch_count:') ||
    reason?.startsWith('media_type:')
  )
    return t('provider.capabilityUnsupported');
  return t('generation.preflightBlocked');
}
