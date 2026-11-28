import type {
  AdminLicensingOverview,
  LicenseTierPricing,
  PaidLicenseTier,
  PaystackCheckoutOrder,
  PaystackPaymentMethod,
  PublicLicenseStatusResponse,
} from '../types';
import { apiFetch, isTauriRuntime, readJsonResponse, socialApiFetch } from './api';
import { auth, syncAdminLicenseConfigToFirestore, syncMachineRecordToFirestore } from './firebase';

const MACHINE_ID_STORAGE_KEY = 'cutline_machine_id';
const LICENSE_CACHE_STORAGE_KEY = 'cutline_license_status_cache';

export interface MachineIdentity {
  machineId: string;
  machineLabel: string;
  platform: string;
  appVersion: string;
}

function detectBrowserPlatform(): { label: string; platform: string } {
  if (typeof navigator === 'undefined') {
    return { label: 'Headless-Client', platform: 'web' };
  }
  const ua = navigator.userAgent || '';
  let os = 'Web';
  if (/Windows/i.test(ua)) os = 'Windows-Browser';
  else if (/Mac/i.test(ua)) os = 'macOS-Browser';
  else if (/Linux/i.test(ua)) os = 'Linux-Browser';
  return {
    label: `${os}-${(navigator.language || 'en').slice(0, 5)}`,
    platform: isTauriRuntime ? 'tauri-desktop' : 'web-browser',
  };
}

export async function getMachineIdentity(): Promise<MachineIdentity> {
  const browserMeta = detectBrowserPlatform();

  if (isTauriRuntime) {
    const internals = (window as unknown as Record<string, any>).__TAURI_INTERNALS__;
    try {
      const sidecarRes = await apiFetch('/api/license/machine-info');
      if (sidecarRes.ok) {
        const info = (await sidecarRes.json()) as {
          machine_id?: string;
          machine_label?: string;
          platform?: string;
        };
        if (info.machine_id) {
          try {
            localStorage.setItem(MACHINE_ID_STORAGE_KEY, info.machine_id);
          } catch {
            // ignore
          }
          return {
            machineId: info.machine_id,
            machineLabel: info.machine_label || 'Cutline-Desktop',
            platform: info.platform || 'tauri-desktop',
            appVersion: '0.1.0',
          };
        }
      }
    } catch {
      // Fallback to native Tauri command below
    }

    if (internals?.invoke) {
      try {
        const tauriId = String(await internals.invoke('get_machine_id'));
        if (tauriId) {
          try {
            localStorage.setItem(MACHINE_ID_STORAGE_KEY, tauriId);
          } catch {
            // ignore
          }
          return {
            machineId: tauriId,
            machineLabel: 'Cutline-Desktop',
            platform: 'tauri-desktop',
            appVersion: '0.1.0',
          };
        }
      } catch {
        // Fallback below
      }
    }
  }

  let storedId = '';
  try {
    storedId = (localStorage.getItem(MACHINE_ID_STORAGE_KEY) || '').trim();
  } catch {
    storedId = '';
  }

  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(storedId)) {
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.toUpperCase();
    storedId = `WEB-${rand}`;
    try {
      localStorage.setItem(MACHINE_ID_STORAGE_KEY, storedId);
    } catch {
      // ignore
    }
  }

  return {
    machineId: storedId,
    machineLabel: browserMeta.label,
    platform: browserMeta.platform,
    appVersion: '0.1.0',
  };
}

export function getCachedMachineIdSync(): string | null {
  try {
    const val = localStorage.getItem(MACHINE_ID_STORAGE_KEY)?.trim();
    return val && val.length >= 4 ? val : null;
  } catch {
    return null;
  }
}

export function saveCachedLicenseStatus(status: PublicLicenseStatusResponse): void {
  try {
    localStorage.setItem(LICENSE_CACHE_STORAGE_KEY, JSON.stringify(status));
  } catch {
    // ignore
  }
}

export function readCachedLicenseStatus(): PublicLicenseStatusResponse | null {
  try {
    const raw = localStorage.getItem(LICENSE_CACHE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as PublicLicenseStatusResponse) : null;
  } catch {
    return null;
  }
}

async function mirrorStatusToFirestoreIfSignedIn(
  identity: MachineIdentity,
  status: PublicLicenseStatusResponse
): Promise<void> {
  if (!status.machine.activeLicenseKey || !status.machine.planType) return;
  if (
    status.machine.status !== 'active' &&
    status.machine.status !== 'expired' &&
    status.machine.status !== 'revoked' &&
    status.machine.status !== 'invalidated_key'
  ) {
    return;
  }
  try {
    await syncMachineRecordToFirestore({
      machineId: identity.machineId,
      hostname: identity.machineLabel,
      platform: identity.platform,
      licenseKey: status.machine.activeLicenseKey,
      planType: status.machine.planType,
      licenseTier:
        status.machine.licenseTier ||
        (status.machine.planType === 'free_launch' ? 'free_launch' : 'monthly'),
      expiresAtIso: status.machine.expiresAtIso || null,
      status: status.machine.status,
    });
  } catch {
    // Non-blocking cloud telemetry sync
  }
}

function buildOfflineFallbackStatus(
  identity: MachineIdentity,
  cached: PublicLicenseStatusResponse | null,
  reasonMessage: string
): PublicLicenseStatusResponse {
  const nowIso = new Date().toISOString();
  const baseConfig = cached?.config || {
    freeLaunchEnabled: true,
    freeLaunchKeyInvalidated: false,
    invalidatedAtIso: null,
    invalidatedReason: null,
    freeLaunchKeyHint: 'CUTLINE-FREE-2026',
    priceKes: 500,
    tierPricesKes: { weekly: 150, monthly: 500, yearly: 5000 },
    plans: [
      {
        tier: 'weekly',
        label: '1 Week Pass',
        durationDays: 7,
        priceKes: 150,
        description: '7 days · 1 machine · Card or M-Pesa',
      },
      {
        tier: 'monthly',
        label: '1 Month Pass',
        durationDays: 30,
        priceKes: 500,
        description: '30 days · 1 machine · Card or M-Pesa',
      },
      {
        tier: 'yearly',
        label: '1 Year Pass',
        durationDays: 365,
        priceKes: 5000,
        description: '365 days · 1 machine · Best value',
      },
    ],
    currency: 'KES',
    paystackMode: 'live' as const,
  };

  if (cached && cached.machine.machineId === identity.machineId) {
    let status = cached.machine.status;
    let licensed = cached.licensed;
    let reason = cached.reason;
    const expIso = cached.machine.expiresAtIso;
    if (status === 'active' && expIso && Date.now() > Date.parse(expIso)) {
      status = 'expired';
      licensed = false;
      reason = `Your license expired on ${new Date(expIso).toLocaleDateString()}.`;
    }
    const isRevoked = status === 'revoked';
    const isExpiredFallback = status === 'expired' || status === 'invalidated_key';
    return {
      ...cached,
      licensed,
      reason: `${reason} (Offline cache · ${reasonMessage})`,
      machine: {
        ...cached.machine,
        status,
        lastSeenAtIso: nowIso,
      },
      entitlements:
        status === 'active'
          ? {
              tier: 'premium',
              isFreeLaunchPremium: cached.machine.planType === 'free_launch',
              canImport: true,
              canExport: true,
              maxExportQuality: '1080p',
              allowStreamCopy: true,
              canAiAnalyze: true,
              upgradeMessage: null,
            }
          : isRevoked
            ? {
                tier: 'revoked',
                isFreeLaunchPremium: false,
                canImport: false,
                canExport: false,
                maxExportQuality: '360p',
                allowStreamCopy: false,
                canAiAnalyze: false,
                upgradeMessage: 'This machine installation has been revoked.',
              }
            : isExpiredFallback || baseConfig.freeLaunchKeyInvalidated
              ? {
                  tier: 'expired_free',
                  isFreeLaunchPremium: false,
                  canImport: false,
                  canExport: true,
                  maxExportQuality: '360p',
                  allowStreamCopy: false,
                  canAiAnalyze: false,
                  upgradeMessage:
                    'Your license has expired or free launch ended. Only 360p clipping on existing videos is enabled until you upgrade.',
                }
              : {
                  tier: 'pending_key',
                  isFreeLaunchPremium: false,
                  canImport: false,
                  canExport: false,
                  maxExportQuality: '360p',
                  allowStreamCopy: false,
                  canAiAnalyze: false,
                  upgradeMessage:
                    'Enter the Free Launch Key or purchase a single-machine pass to unlock all features.',
                },
    };
  }

  return {
    licensed: false,
    reason: `Local desktop machine registered (${identity.machineId}). Cloud sync unavailable: ${reasonMessage}`,
    machine: {
      machineId: identity.machineId,
      machineLabel: identity.machineLabel,
      platform: identity.platform,
      appVersion: identity.appVersion,
      activeLicenseKey: null,
      planType: null,
      licenseTier: null,
      expiresAtIso: null,
      status: 'pending_key',
      installedAtIso: nowIso,
      lastSeenAtIso: nowIso,
      activationCount: 0,
      ownerUid: auth.currentUser?.uid || null,
    },
    entitlements: {
      tier: 'pending_key',
      isFreeLaunchPremium: false,
      canImport: false,
      canExport: false,
      maxExportQuality: '360p',
      allowStreamCopy: false,
      canAiAnalyze: false,
      upgradeMessage:
        'Enter the Free Launch Key to unlock all premium features, or connect to Cutline Cloud to purchase/verify a single-machine pass.',
    },
    summary: cached?.summary || {
      totalMachines: 1,
      activeMachines: 0,
      freeKeyMachines: 0,
      paidMachines: 0,
      expiredMachines: 0,
      invalidatedMachines: 0,
      pendingMachines: 1,
      totalPaidKeysIssued: 0,
      freeLaunchActive: !baseConfig.freeLaunchKeyInvalidated,
      freeLaunchInvalidated: baseConfig.freeLaunchKeyInvalidated,
    },
    config: baseConfig,
  };
}

export async function fetchMachineLicenseStatus(): Promise<{
  identity: MachineIdentity;
  status: PublicLicenseStatusResponse;
  offlineFallback?: boolean;
  offlineError?: string;
}> {
  const identity = await getMachineIdentity();
  try {
    const res = await socialApiFetch('/api/license/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: identity.machineId,
        machineLabel: identity.machineLabel,
        platform: identity.platform,
        appVersion: identity.appVersion,
        ownerUid: auth.currentUser?.uid || null,
      }),
    });
    const status = await readJsonResponse<PublicLicenseStatusResponse>(res);
    saveCachedLicenseStatus(status);
    void mirrorStatusToFirestoreIfSignedIn(identity, status);
    return { identity, status, offlineFallback: false };
  } catch (err: any) {
    const errMsg = err?.message || 'Unable to reach Cutline Cloud backend.';
    const fallback = buildOfflineFallbackStatus(identity, readCachedLicenseStatus(), errMsg);
    saveCachedLicenseStatus(fallback);
    return {
      identity,
      status: fallback,
      offlineFallback: true,
      offlineError: errMsg,
    };
  }
}

export async function activateMachineLicenseKey(
  licenseKey: string
): Promise<PublicLicenseStatusResponse> {
  const identity = await getMachineIdentity();
  const normalized = licenseKey.trim().toUpperCase();
  try {
    const res = await socialApiFetch('/api/license/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: identity.machineId,
        machineLabel: identity.machineLabel,
        platform: identity.platform,
        appVersion: identity.appVersion,
        ownerUid: auth.currentUser?.uid || null,
        licenseKey: licenseKey.trim(),
      }),
    });
    const status = await readJsonResponse<PublicLicenseStatusResponse>(res);
    saveCachedLicenseStatus(status);
    await mirrorStatusToFirestoreIfSignedIn(identity, status);
    return status;
  } catch (err: any) {
    const cached = readCachedLicenseStatus();
    const expectedFreeKey = (cached?.config.freeLaunchKeyHint || 'CUTLINE-FREE-2026').toUpperCase();
    if (
      isTauriRuntime &&
      normalized === expectedFreeKey &&
      !cached?.config.freeLaunchKeyInvalidated &&
      /Could not reach Cutline Cloud|Failed to fetch|HTML sign-in|HTML shell/i.test(
        String(err?.message || '')
      )
    ) {
      const base = buildOfflineFallbackStatus(identity, cached, 'Offline Free Launch activation');
      const localActive: PublicLicenseStatusResponse = {
        ...base,
        licensed: true,
        reason: `Active on Free Launch Key (${expectedFreeKey}, local desktop mode).`,
        machine: {
          ...base.machine,
          activeLicenseKey: expectedFreeKey,
          planType: 'free_launch',
          licenseTier: 'free_launch',
          expiresAtIso: null,
          status: 'active',
          activationCount: (base.machine.activationCount || 0) + 1,
          lastSeenAtIso: new Date().toISOString(),
        },
        entitlements: {
          tier: 'premium',
          isFreeLaunchPremium: true,
          canImport: true,
          canExport: true,
          maxExportQuality: '1080p',
          allowStreamCopy: true,
          canAiAnalyze: true,
          upgradeMessage: null,
        },
      };
      saveCachedLicenseStatus(localActive);
      return localActive;
    }
    throw err;
  }
}

export async function initializePaystackPurchase(params: {
  email: string;
  phoneNumber?: string;
  tier: PaidLicenseTier;
  paymentMethod: PaystackPaymentMethod;
}): Promise<PaystackCheckoutOrder> {
  const identity = await getMachineIdentity();
  const res = await socialApiFetch('/api/license/paystack/initialize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      machineId: identity.machineId,
      machineLabel: identity.machineLabel,
      platform: identity.platform,
      appVersion: identity.appVersion,
      ownerUid: auth.currentUser?.uid || null,
      email: params.email.trim(),
      phoneNumber: params.phoneNumber?.trim() || undefined,
      tier: params.tier,
      paymentMethod: params.paymentMethod,
    }),
  });
  const data = await readJsonResponse<{ order: PaystackCheckoutOrder }>(res);
  return data.order;
}

export async function verifyPaystackOrderStatus(reference: string): Promise<{
  order: PaystackCheckoutOrder;
  status: PublicLicenseStatusResponse;
}> {
  const res = await socialApiFetch(
    `/api/license/paystack/verify/${encodeURIComponent(reference)}`
  );
  const data = await readJsonResponse<{
    order: PaystackCheckoutOrder;
    status: PublicLicenseStatusResponse;
  }>(res);
  if (data.status) {
    saveCachedLicenseStatus(data.status);
  }
  return data;
}

export async function confirmPaystackSandboxCheckout(
  reference: string,
  cancelled = false,
  channel?: 'card' | 'mobile_money'
): Promise<{
  order: PaystackCheckoutOrder;
  status: PublicLicenseStatusResponse;
}> {
  const res = await socialApiFetch('/api/license/paystack/sandbox-confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reference, cancelled, channel }),
  });
  const data = await readJsonResponse<{
    order: PaystackCheckoutOrder;
    status: PublicLicenseStatusResponse;
  }>(res);
  if (data.status) {
    saveCachedLicenseStatus(data.status);
  }
  return data;
}

async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Firebase Google Auth (collkip@gmail.com) first.');
  }
  const idToken = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${idToken}`,
  };
}

export async function fetchAdminLicensingOverview(): Promise<AdminLicensingOverview> {
  const headers = await getAdminAuthHeaders();
  const res = await socialApiFetch('/api/license/admin/overview', { headers });
  const overview = await readJsonResponse<AdminLicensingOverview>(res);
  void syncAdminLicenseConfigToFirestore({
    freeLaunchEnabled: overview.config.freeLaunchEnabled,
    freeLaunchKeyCode: overview.config.freeLaunchKey,
    freeLaunchKeyInvalidated: overview.config.freeLaunchKeyInvalidated,
    launchKeyInvalidatedReason: overview.config.invalidatedReason,
    weeklyPriceKes: overview.config.tierPricesKes.weekly,
    singleMachinePriceKes: overview.config.tierPricesKes.monthly,
    yearlyPriceKes: overview.config.tierPricesKes.yearly,
  }).catch(() => {});
  return overview;
}

export async function adminInvalidateFreeKey(reason?: string): Promise<AdminLicensingOverview> {
  const headers = await getAdminAuthHeaders();
  const res = await socialApiFetch('/api/license/admin/invalidate-free-key', {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason }),
  });
  const overview = await readJsonResponse<AdminLicensingOverview>(res);
  void syncAdminLicenseConfigToFirestore({
    freeLaunchEnabled: overview.config.freeLaunchEnabled,
    freeLaunchKeyCode: overview.config.freeLaunchKey,
    freeLaunchKeyInvalidated: overview.config.freeLaunchKeyInvalidated,
    launchKeyInvalidatedReason: overview.config.invalidatedReason,
    weeklyPriceKes: overview.config.tierPricesKes.weekly,
    singleMachinePriceKes: overview.config.tierPricesKes.monthly,
    yearlyPriceKes: overview.config.tierPricesKes.yearly,
  }).catch(() => {});
  return overview;
}

export async function adminReactivateFreeKey(params: {
  newKeyCode?: string;
  showHint?: boolean;
  priceKes?: number;
  currency?: string;
  tierPricesKes?: Partial<LicenseTierPricing>;
}): Promise<AdminLicensingOverview> {
  const headers = await getAdminAuthHeaders();
  const res = await socialApiFetch('/api/license/admin/reactivate-free-key', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const overview = await readJsonResponse<AdminLicensingOverview>(res);
  void syncAdminLicenseConfigToFirestore({
    freeLaunchEnabled: overview.config.freeLaunchEnabled,
    freeLaunchKeyCode: overview.config.freeLaunchKey,
    freeLaunchKeyInvalidated: overview.config.freeLaunchKeyInvalidated,
    launchKeyInvalidatedReason: overview.config.invalidatedReason,
    weeklyPriceKes: overview.config.tierPricesKes.weekly,
    singleMachinePriceKes: overview.config.tierPricesKes.monthly,
    yearlyPriceKes: overview.config.tierPricesKes.yearly,
  }).catch(() => {});
  return overview;
}

export async function adminUpdateMachineOrLicense(params: {
  machineId?: string;
  machineStatus?: 'active' | 'revoked';
  licenseKey?: string;
  licenseStatus?: 'active' | 'invalidated';
}): Promise<AdminLicensingOverview> {
  const headers = await getAdminAuthHeaders();
  const res = await socialApiFetch('/api/license/admin/machine-status', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return readJsonResponse<AdminLicensingOverview>(res);
}

export async function adminIssueSingleMachineKey(params: {
  targetMachineId?: string;
  tier?: PaidLicenseTier;
  note?: string;
  amountKes?: number;
}): Promise<{ license: AdminLicensingOverview['licenses'][number]; overview: AdminLicensingOverview }> {
  const headers = await getAdminAuthHeaders();
  const res = await socialApiFetch('/api/license/admin/issue-key', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  return readJsonResponse(res);
}
