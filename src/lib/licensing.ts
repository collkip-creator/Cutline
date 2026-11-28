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

export async function fetchMachineLicenseStatus(): Promise<{
  identity: MachineIdentity;
  status: PublicLicenseStatusResponse;
}> {
  const identity = await getMachineIdentity();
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
  return { identity, status };
}

export async function activateMachineLicenseKey(
  licenseKey: string
): Promise<PublicLicenseStatusResponse> {
  const identity = await getMachineIdentity();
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
