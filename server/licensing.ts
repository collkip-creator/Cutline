import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const ADMIN_EMAIL = 'collkip@gmail.com';
const DEFAULT_FREE_LAUNCH_KEY = 'CUTLINE-FREE-2026';

export type LicensePlanType = 'free_launch' | 'paystack_single';
export type PaidLicenseTier = 'weekly' | 'monthly' | 'yearly';
export type LicenseTier = 'free_launch' | PaidLicenseTier;
export type PaystackPaymentMethod = 'all' | 'card' | 'mobile_money';
export type MachineLicenseStatus =
  | 'pending_key'
  | 'active'
  | 'expired'
  | 'invalidated_key'
  | 'revoked';
export type LicenseRecordStatus = 'active' | 'invalidated';
export type PaystackOrderStatus = 'pending' | 'paid' | 'failed';
export type ExportQuality = '360p' | '720p' | '1080p';
export type EntitlementTier = 'premium' | 'expired_free' | 'pending_key' | 'revoked';

export interface MachineEntitlements {
  tier: EntitlementTier;
  isFreeLaunchPremium: boolean;
  canImport: boolean;
  canExport: boolean;
  maxExportQuality: ExportQuality;
  allowStreamCopy: boolean;
  canAiAnalyze: boolean;
  upgradeMessage: string | null;
}

export interface LicenseTierPricing {
  weekly: number;
  monthly: number;
  yearly: number;
}

export interface LicensePlanOption {
  tier: PaidLicenseTier;
  label: string;
  durationDays: number;
  priceKes: number;
  description: string;
}

export const TIER_DURATIONS_DAYS: Record<PaidLicenseTier, number> = {
  weekly: 7,
  monthly: 30,
  yearly: 365,
};

export const TIER_LABELS: Record<LicenseTier, string> = {
  free_launch: 'Free Launch Pass',
  weekly: '1 Week Pass',
  monthly: '1 Month Pass',
  yearly: '1 Year Pass',
};

export interface LicenseConfigState {
  freeLaunchEnabled: boolean;
  freeLaunchKey: string;
  freeLaunchKeyInvalidated: boolean;
  invalidatedAtIso: string | null;
  invalidatedReason: string | null;
  showPromoKeyHint: boolean;
  priceKes: number;
  tierPricesKes: LicenseTierPricing;
  currency: string;
  updatedAtIso: string;
}

export interface MachineRecord {
  machineId: string;
  machineLabel: string;
  platform: string;
  appVersion: string;
  activeLicenseKey: string | null;
  planType: LicensePlanType | null;
  licenseTier: LicenseTier | null;
  expiresAtIso: string | null;
  status: MachineLicenseStatus;
  installedAtIso: string;
  lastSeenAtIso: string;
  activationCount: number;
  ownerUid: string | null;
}

export interface LicenseRecord {
  licenseKey: string;
  planType: LicensePlanType;
  tier: LicenseTier;
  durationDays: number | null;
  expiresAtIso: string | null;
  status: LicenseRecordStatus;
  maxMachines: number;
  boundMachineId: string | null;
  boundMachineLabel: string | null;
  ownerUid: string | null;
  customerEmailMasked: string | null;
  paystackReference: string | null;
  amountKes: number;
  createdAtIso: string;
  activatedAtIso: string | null;
  invalidatedAtIso: string | null;
  note: string | null;
}

export interface PaystackOrderRecord {
  reference: string;
  accessCode: string | null;
  authorizationUrl: string | null;
  machineId: string;
  machineLabel: string;
  platform: string;
  customerEmailMasked: string;
  phoneMasked: string | null;
  tier: PaidLicenseTier;
  durationDays: number;
  paymentMethod: PaystackPaymentMethod;
  channel: string;
  currency: string;
  amountKes: number;
  status: PaystackOrderStatus;
  resultDesc: string;
  paystackTransactionId: string | null;
  issuedLicenseKey: string | null;
  isSandbox: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface LicensingStore {
  config: LicenseConfigState;
  machines: Record<string, MachineRecord>;
  licenses: Record<string, LicenseRecord>;
  paystackOrders: Record<string, PaystackOrderRecord>;
}

export interface LicensingSummary {
  totalMachines: number;
  activeMachines: number;
  freeKeyMachines: number;
  paidMachines: number;
  expiredMachines: number;
  invalidatedMachines: number;
  pendingMachines: number;
  totalPaidKeysIssued: number;
  freeLaunchActive: boolean;
  freeLaunchInvalidated: boolean;
}

export interface PublicLicenseStatus {
  licensed: boolean;
  reason: string;
  machine: MachineRecord;
  entitlements: MachineEntitlements;
  summary: LicensingSummary;
  config: {
    freeLaunchEnabled: boolean;
    freeLaunchKeyInvalidated: boolean;
    invalidatedAtIso: string | null;
    invalidatedReason: string | null;
    freeLaunchKeyHint: string | null;
    priceKes: number;
    tierPricesKes: LicenseTierPricing;
    plans: LicensePlanOption[];
    currency: string;
    paystackMode: 'live' | 'sandbox_test';
  };
}

export class LicensingError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function defaultStorePath(): string {
  return path.join(process.cwd(), 'data', 'licensing.json');
}

function parsePositiveIntEnv(envName: string, fallback: number): number {
  const parsed = Number(process.env[envName]);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.round(parsed) : fallback;
}

function getDefaultTierPricesKes(): LicenseTierPricing {
  return {
    weekly: parsePositiveIntEnv('LICENSE_PRICE_WEEKLY_KES', 150),
    monthly: parsePositiveIntEnv('LICENSE_PRICE_KES', 500),
    yearly: parsePositiveIntEnv('LICENSE_PRICE_YEARLY_KES', 5000),
  };
}

function getPaystackCurrency(): string {
  const cur = String(process.env.PAYSTACK_CURRENCY || 'KES').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cur) ? cur : 'KES';
}

export function buildLicensePlans(config: LicenseConfigState): LicensePlanOption[] {
  const t = config.tierPricesKes || getDefaultTierPricesKes();
  return [
    {
      tier: 'weekly',
      label: '1 Week Pass',
      durationDays: 7,
      priceKes: t.weekly,
      description: '7 days · 1 machine · Card or M-Pesa',
    },
    {
      tier: 'monthly',
      label: '1 Month Pass',
      durationDays: 30,
      priceKes: t.monthly,
      description: '30 days · 1 machine · Card or M-Pesa',
    },
    {
      tier: 'yearly',
      label: '1 Year Pass',
      durationDays: 365,
      priceKes: t.yearly,
      description: '365 days · 1 machine · Best value',
    },
  ];
}

export function computeExpiryIso(startIso: string, durationDays: number): string {
  const startMs = Date.parse(startIso);
  const safeStart = Number.isFinite(startMs) ? startMs : Date.now();
  return new Date(safeStart + durationDays * 86_400_000).toISOString();
}

export function normalizePaidTier(raw?: string): PaidLicenseTier {
  if (raw === undefined || raw === null || raw === '') return 'monthly';
  const cleaned = String(raw).trim().toLowerCase();
  if (cleaned === 'weekly' || cleaned === 'monthly' || cleaned === 'yearly') {
    return cleaned;
  }
  throw new LicensingError(
    400,
    'invalid_tier',
    'License period must be weekly (1 week), monthly (1 month), or yearly (1 year).'
  );
}

export function normalizePaymentMethod(raw?: string): PaystackPaymentMethod {
  if (raw === undefined || raw === null || raw === '') return 'all';
  const cleaned = String(raw).trim().toLowerCase();
  if (cleaned === 'all' || cleaned === 'card' || cleaned === 'mobile_money') {
    return cleaned;
  }
  throw new LicensingError(
    400,
    'invalid_payment_method',
    'Payment method must be all (Card + M-Pesa), card, or mobile_money.'
  );
}

export function normalizeExportQuality(raw?: unknown): ExportQuality {
  if (raw === undefined || raw === null || raw === '') return '1080p';
  const cleaned = String(raw).trim().toLowerCase();
  if (cleaned === '360p' || cleaned === '720p' || cleaned === '1080p') {
    return cleaned;
  }
  throw new LicensingError(
    400,
    'invalid_export_quality',
    'Export quality must be 360p, 720p, or 1080p.'
  );
}

export function computeMachineEntitlements(
  store: LicensingStore,
  machine: MachineRecord
): MachineEntitlements {
  if (machine.status === 'revoked') {
    return {
      tier: 'revoked',
      isFreeLaunchPremium: false,
      canImport: false,
      canExport: false,
      maxExportQuality: '360p',
      allowStreamCopy: false,
      canAiAnalyze: false,
      upgradeMessage: 'This machine installation has been revoked by the administrator.',
    };
  }

  if (machine.status === 'active') {
    return {
      tier: 'premium',
      isFreeLaunchPremium: machine.planType === 'free_launch',
      canImport: true,
      canExport: true,
      maxExportQuality: '1080p',
      allowStreamCopy: true,
      canAiAnalyze: true,
      upgradeMessage: null,
    };
  }

  if (machine.status === 'pending_key' && !store.config.freeLaunchKeyInvalidated) {
    return {
      tier: 'pending_key',
      isFreeLaunchPremium: false,
      canImport: false,
      canExport: false,
      maxExportQuality: '360p',
      allowStreamCopy: false,
      canAiAnalyze: false,
      upgradeMessage:
        'Enter the Free Launch Key to unlock all premium features, or purchase a single-machine pass via Card or M-Pesa.',
    };
  }

  const isExpired = machine.status === 'expired';
  return {
    tier: 'expired_free',
    isFreeLaunchPremium: false,
    canImport: false,
    canExport: true,
    maxExportQuality: '360p',
    allowStreamCopy: false,
    canAiAnalyze: false,
    upgradeMessage: isExpired
      ? 'Your license key has expired. You can still clip and export at 360p, but importing new videos/SRTs and exporting in 720p/1080p HD or Stream Copy require an upgrade.'
      : 'Free launch access has ended. You can clip existing videos at 360p only; importing new media and 720p/1080p HD exports require upgrading to a paid pass.',
  };
}

function createInitialStore(): LicensingStore {
  const now = new Date().toISOString();
  const initialFreeKey = (process.env.FREE_LAUNCH_LICENSE_KEY || DEFAULT_FREE_LAUNCH_KEY)
    .trim()
    .toUpperCase();
  const tierPricesKes = getDefaultTierPricesKes();
  return {
    config: {
      freeLaunchEnabled: true,
      freeLaunchKey: initialFreeKey || DEFAULT_FREE_LAUNCH_KEY,
      freeLaunchKeyInvalidated: false,
      invalidatedAtIso: null,
      invalidatedReason: null,
      showPromoKeyHint: true,
      priceKes: tierPricesKes.monthly,
      tierPricesKes,
      currency: getPaystackCurrency(),
      updatedAtIso: now,
    },
    machines: {},
    licenses: {
      [initialFreeKey || DEFAULT_FREE_LAUNCH_KEY]: {
        licenseKey: initialFreeKey || DEFAULT_FREE_LAUNCH_KEY,
        planType: 'free_launch',
        tier: 'free_launch',
        durationDays: null,
        expiresAtIso: null,
        status: 'active',
        maxMachines: 100000,
        boundMachineId: null,
        boundMachineLabel: null,
        ownerUid: null,
        customerEmailMasked: null,
        paystackReference: null,
        amountKes: 0,
        createdAtIso: now,
        activatedAtIso: null,
        invalidatedAtIso: null,
        note: 'Initial free launch promo key for early adopters (multi-machine until invalidated).',
      },
    },
    paystackOrders: {},
  };
}

export function sanitizeMachineId(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  if (cleaned.length < 4 || cleaned.length > 128) {
    throw new LicensingError(
      400,
      'invalid_machine_id',
      'Invalid machine_id (must be 4-128 alphanumeric, underscore, or dash characters).'
    );
  }
  return cleaned;
}

export function normalizeLicenseKey(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (cleaned.length < 4 || cleaned.length > 80) {
    throw new LicensingError(400, 'invalid_license_key', 'Please enter a valid license key.');
  }
  return cleaned;
}

export function normalizeCustomerEmail(raw: string): string {
  const email = String(raw || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new LicensingError(
      400,
      'invalid_email',
      'Enter a valid email address for your Paystack receipt and license key.'
    );
  }
  return email;
}

export function maskEmail(email: string): string {
  const parts = String(email || '').split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const visible = local.length <= 2 ? local[0] || '*' : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}

export function normalizeOptionalPhone(raw?: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[^\d]/g, '');
  let normalized = digits;
  if (digits.startsWith('0') && digits.length === 10) {
    normalized = `254${digits.slice(1)}`;
  } else if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    normalized = `254${digits}`;
  }
  if (normalized.length < 9 || normalized.length > 15) {
    throw new LicensingError(
      400,
      'invalid_phone',
      'Optional mobile money phone number must be valid (e.g. 0712345678 or 254712345678).'
    );
  }
  return normalized;
}

export function maskPhoneNumber(normalizedPhone: string | null): string | null {
  if (!normalizedPhone) return null;
  if (normalizedPhone.length < 7) return '***';
  return `${normalizedPhone.slice(0, 5)}***${normalizedPhone.slice(-3)}`;
}

export function loadLicensingStore(storePath = defaultStorePath()): LicensingStore {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  if (!fs.existsSync(storePath)) {
    const initial = createInitialStore();
    saveLicensingStore(initial, storePath);
    return initial;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Record<string, any>;
    const fallback = createInitialStore();
    const cfg = raw.config || fallback.config;
    const defaultTiers = getDefaultTierPricesKes();
    const rawTiers = cfg.tierPricesKes || {};
    const monthlyPrice = Math.max(
      1,
      Math.round(Number(rawTiers.monthly || cfg.priceKes || cfg.mpesaPriceKes || defaultTiers.monthly))
    );
    const tierPricesKes: LicenseTierPricing = {
      weekly: Math.max(1, Math.round(Number(rawTiers.weekly || defaultTiers.weekly))),
      monthly: monthlyPrice,
      yearly: Math.max(1, Math.round(Number(rawTiers.yearly || defaultTiers.yearly))),
    };

    const rawMachines =
      raw.machines && typeof raw.machines === 'object' ? (raw.machines as Record<string, any>) : {};
    const machines: Record<string, MachineRecord> = {};
    for (const [id, m] of Object.entries(rawMachines)) {
      machines[id] = {
        ...m,
        licenseTier: m.licenseTier || (m.planType === 'paystack_single' ? 'monthly' : m.planType || null),
        expiresAtIso: m.expiresAtIso || null,
      };
    }

    const rawLicenses =
      raw.licenses && typeof raw.licenses === 'object' ? (raw.licenses as Record<string, any>) : fallback.licenses;
    const licenses: Record<string, LicenseRecord> = {};
    for (const [k, l] of Object.entries(rawLicenses)) {
      const planType: LicensePlanType = l.planType === 'free_launch' ? 'free_launch' : 'paystack_single';
      const tier: LicenseTier =
        l.tier || (planType === 'free_launch' ? 'free_launch' : 'monthly');
      licenses[k] = {
        ...l,
        planType,
        tier,
        durationDays:
          typeof l.durationDays === 'number'
            ? l.durationDays
            : planType === 'free_launch'
              ? null
              : TIER_DURATIONS_DAYS[tier as PaidLicenseTier] || 30,
        expiresAtIso: l.expiresAtIso || null,
      };
    }

    const store: LicensingStore = {
      config: {
        freeLaunchEnabled: Boolean(cfg.freeLaunchEnabled ?? true),
        freeLaunchKey: String(cfg.freeLaunchKey || DEFAULT_FREE_LAUNCH_KEY),
        freeLaunchKeyInvalidated: Boolean(cfg.freeLaunchKeyInvalidated ?? false),
        invalidatedAtIso: cfg.invalidatedAtIso || null,
        invalidatedReason: cfg.invalidatedReason || null,
        showPromoKeyHint: Boolean(cfg.showPromoKeyHint ?? true),
        priceKes: tierPricesKes.monthly,
        tierPricesKes,
        currency: String(cfg.currency || getPaystackCurrency()),
        updatedAtIso: String(cfg.updatedAtIso || new Date().toISOString()),
      },
      machines,
      licenses,
      paystackOrders:
        raw.paystackOrders && typeof raw.paystackOrders === 'object' ? raw.paystackOrders : {},
    };
    return store;
  } catch {
    const fallback = createInitialStore();
    saveLicensingStore(fallback, storePath);
    return fallback;
  }
}

export function saveLicensingStore(store: LicensingStore, storePath = defaultStorePath()): void {
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const tmpPath = `${storePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpPath, storePath);
}

export function computeLicensingSummary(store: LicensingStore): LicensingSummary {
  const allMachines = Object.values(store.machines);
  const allLicenses = Object.values(store.licenses);
  const activeMachines = allMachines.filter((m) => m.status === 'active').length;
  const freeKeyMachines = allMachines.filter(
    (m) => m.planType === 'free_launch' && m.status === 'active'
  ).length;
  const paidMachines = allMachines.filter(
    (m) => m.planType === 'paystack_single' && m.status === 'active'
  ).length;
  const expiredMachines = allMachines.filter((m) => m.status === 'expired').length;
  const invalidatedMachines = allMachines.filter(
    (m) => m.status === 'invalidated_key' || m.status === 'revoked'
  ).length;
  const pendingMachines = allMachines.filter((m) => m.status === 'pending_key').length;
  const totalPaidKeysIssued = allLicenses.filter((l) => l.planType === 'paystack_single').length;

  return {
    totalMachines: allMachines.length,
    activeMachines,
    freeKeyMachines,
    paidMachines,
    expiredMachines,
    invalidatedMachines,
    pendingMachines,
    totalPaidKeysIssued,
    freeLaunchActive: store.config.freeLaunchEnabled && !store.config.freeLaunchKeyInvalidated,
    freeLaunchInvalidated: store.config.freeLaunchKeyInvalidated,
  };
}

export function isPaystackConfigured(): boolean {
  return Boolean(process.env.PAYSTACK_SECRET_KEY?.trim());
}

function generateSingleMachineLicenseKey(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return `CUTLINE-PK-${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

function upsertMachineHeartbeat(
  store: LicensingStore,
  params: {
    machineId: string;
    machineLabel?: string;
    platform?: string;
    appVersion?: string;
    ownerUid?: string | null;
  }
): MachineRecord {
  const now = new Date().toISOString();
  const id = sanitizeMachineId(params.machineId);
  const existing = store.machines[id];
  const label = (params.machineLabel || existing?.machineLabel || `Machine-${id.slice(-6)}`).slice(0, 120);
  const platform = (params.platform || existing?.platform || 'unknown').slice(0, 60);
  const appVersion = (params.appVersion || existing?.appVersion || '0.1.0').slice(0, 40);
  const ownerUid = params.ownerUid !== undefined ? params.ownerUid : existing?.ownerUid || null;

  if (!existing) {
    const created: MachineRecord = {
      machineId: id,
      machineLabel: label,
      platform,
      appVersion,
      activeLicenseKey: null,
      planType: null,
      licenseTier: null,
      expiresAtIso: null,
      status: 'pending_key',
      installedAtIso: now,
      lastSeenAtIso: now,
      activationCount: 0,
      ownerUid,
    };
    store.machines[id] = created;
    return created;
  }

  existing.machineLabel = label;
  existing.platform = platform;
  existing.appVersion = appVersion;
  existing.lastSeenAtIso = now;
  if (ownerUid) {
    existing.ownerUid = ownerUid;
  }
  return existing;
}

function evaluateMachineEntitlement(
  store: LicensingStore,
  machine: MachineRecord
): { licensed: boolean; reason: string } {
  if (machine.status === 'revoked') {
    return {
      licensed: false,
      reason: 'This machine installation has been revoked by the administrator.',
    };
  }
  if (!machine.activeLicenseKey) {
    if (store.config.freeLaunchKeyInvalidated) {
      return {
        licensed: false,
        reason:
          store.config.invalidatedReason ||
          'Free launch period has ended. Purchase a 1-Week, 1-Month, or 1-Year single-machine Paystack license via Card or M-Pesa.',
      };
    }
    return {
      licensed: false,
      reason: 'Machine registered. Enter the Free Launch Key or purchase a Paystack single-machine pass.',
    };
  }

  const lic = store.licenses[machine.activeLicenseKey];
  if (!lic || lic.status === 'invalidated') {
    machine.status = 'invalidated_key';
    return {
      licensed: false,
      reason:
        store.config.invalidatedReason ||
        'Your license key was invalidated. Purchase a single-machine pass via Paystack (Card or M-Pesa).',
    };
  }

  if (lic.planType === 'free_launch') {
    if (store.config.freeLaunchKeyInvalidated || !store.config.freeLaunchEnabled) {
      machine.status = 'invalidated_key';
      return {
        licensed: false,
        reason:
          store.config.invalidatedReason ||
          'The free launch key has been invalidated. Upgrade with a 1-Week, 1-Month, or 1-Year single-machine pass.',
      };
    }
    machine.licenseTier = 'free_launch';
    machine.expiresAtIso = null;
    machine.status = 'active';
    return { licensed: true, reason: 'Active on Free Launch Key.' };
  }

  // paystack_single strict 1-machine binding check
  if (lic.boundMachineId !== machine.machineId) {
    machine.status = 'invalidated_key';
    return {
      licensed: false,
      reason: 'Single-machine Paystack license is bound to a different machine.',
    };
  }

  const tier: PaidLicenseTier =
    lic.tier === 'weekly' || lic.tier === 'monthly' || lic.tier === 'yearly'
      ? lic.tier
      : 'monthly';
  machine.licenseTier = tier;
  machine.expiresAtIso = lic.expiresAtIso;

  if (lic.expiresAtIso) {
    const expiryMs = Date.parse(lic.expiresAtIso);
    if (Number.isFinite(expiryMs) && Date.now() > expiryMs) {
      machine.status = 'expired';
      const prices = store.config.tierPricesKes;
      return {
        licensed: false,
        reason: `Your ${TIER_LABELS[tier]} (${lic.licenseKey}) expired on ${new Date(
          expiryMs
        ).toLocaleDateString()}. Renew for 1 Week (${store.config.currency} ${prices.weekly}), 1 Month (${store.config.currency} ${prices.monthly}), or 1 Year (${store.config.currency} ${prices.yearly}) via Card or M-Pesa.`,
      };
    }
  }

  machine.status = 'active';
  const expiryLabel = lic.expiresAtIso
    ? ` (valid until ${new Date(lic.expiresAtIso).toLocaleDateString()})`
    : '';
  return {
    licensed: true,
    reason: `Active on Paystack ${TIER_LABELS[tier]}${expiryLabel}.`,
  };
}

export function buildPublicLicenseStatus(
  params: {
    machineId: string;
    machineLabel?: string;
    platform?: string;
    appVersion?: string;
    ownerUid?: string | null;
  },
  storePath = defaultStorePath()
): PublicLicenseStatus {
  const store = loadLicensingStore(storePath);
  const machine = upsertMachineHeartbeat(store, params);
  const { licensed, reason } = evaluateMachineEntitlement(store, machine);
  const entitlements = computeMachineEntitlements(store, machine);
  saveLicensingStore(store, storePath);

  return {
    licensed,
    reason,
    machine,
    entitlements,
    summary: computeLicensingSummary(store),
    config: {
      freeLaunchEnabled: store.config.freeLaunchEnabled,
      freeLaunchKeyInvalidated: store.config.freeLaunchKeyInvalidated,
      invalidatedAtIso: store.config.invalidatedAtIso,
      invalidatedReason: store.config.invalidatedReason,
      freeLaunchKeyHint:
        store.config.freeLaunchEnabled &&
        !store.config.freeLaunchKeyInvalidated &&
        store.config.showPromoKeyHint
          ? store.config.freeLaunchKey
          : null,
      priceKes: store.config.priceKes,
      tierPricesKes: store.config.tierPricesKes,
      plans: buildLicensePlans(store.config),
      currency: store.config.currency,
      paystackMode: isPaystackConfigured() ? 'live' : 'sandbox_test',
    },
  };
}

export function activateLicenseForMachine(
  params: {
    machineId: string;
    licenseKey: string;
    machineLabel?: string;
    platform?: string;
    appVersion?: string;
    ownerUid?: string | null;
  },
  storePath = defaultStorePath()
): PublicLicenseStatus {
  const store = loadLicensingStore(storePath);
  const machine = upsertMachineHeartbeat(store, params);
  if (machine.status === 'revoked') {
    throw new LicensingError(
      403,
      'machine_revoked',
      'This machine has been revoked by the Cutline Studio administrator.'
    );
  }

  const normalizedKey = normalizeLicenseKey(params.licenseKey);
  const now = new Date().toISOString();
  const lic = store.licenses[normalizedKey];

  if (!lic) {
    throw new LicensingError(
      404,
      'key_not_found',
      `License key "${normalizedKey}" was not found.`
    );
  }

  if (lic.planType === 'free_launch') {
    if (
      store.config.freeLaunchKeyInvalidated ||
      !store.config.freeLaunchEnabled ||
      lic.status === 'invalidated'
    ) {
      throw new LicensingError(
        403,
        'free_key_invalidated',
        store.config.invalidatedReason ||
          'This free launch key has been invalidated. Purchase a single-machine Paystack key to continue.'
      );
    }
    machine.activeLicenseKey = lic.licenseKey;
    machine.planType = 'free_launch';
    machine.licenseTier = 'free_launch';
    machine.expiresAtIso = null;
    machine.status = 'active';
    machine.activationCount += 1;
    machine.lastSeenAtIso = now;
    lic.activatedAtIso = lic.activatedAtIso || now;
    saveLicensingStore(store, storePath);
    return buildPublicLicenseStatus(params, storePath);
  }

  // paystack_single
  if (lic.status === 'invalidated') {
    throw new LicensingError(
      403,
      'license_invalidated',
      'This single-machine license key has been invalidated.'
    );
  }

  if (lic.boundMachineId && lic.boundMachineId !== machine.machineId) {
    throw new LicensingError(
      409,
      'machine_mismatch',
      `Key ${lic.licenseKey} is already activated on machine "${lic.boundMachineLabel || lic.boundMachineId}". Each Paystack key is locked to 1 machine only.`
    );
  }

  if (lic.expiresAtIso && Date.now() > Date.parse(lic.expiresAtIso)) {
    throw new LicensingError(
      403,
      'license_expired',
      `Key ${lic.licenseKey} expired on ${new Date(lic.expiresAtIso).toLocaleDateString()}. Purchase a new Weekly, Monthly, or Yearly key via Paystack.`
    );
  }

  const paidTier: PaidLicenseTier =
    lic.tier === 'weekly' || lic.tier === 'monthly' || lic.tier === 'yearly'
      ? lic.tier
      : 'monthly';
  const durationDays = lic.durationDays || TIER_DURATIONS_DAYS[paidTier];
  if (!lic.expiresAtIso) {
    lic.expiresAtIso = computeExpiryIso(now, durationDays);
  }

  lic.tier = paidTier;
  lic.durationDays = durationDays;
  lic.boundMachineId = machine.machineId;
  lic.boundMachineLabel = machine.machineLabel;
  lic.activatedAtIso = lic.activatedAtIso || now;
  if (params.ownerUid && !lic.ownerUid) {
    lic.ownerUid = params.ownerUid;
  }

  machine.activeLicenseKey = lic.licenseKey;
  machine.planType = 'paystack_single';
  machine.licenseTier = paidTier;
  machine.expiresAtIso = lic.expiresAtIso;
  machine.status = 'active';
  machine.activationCount += 1;
  machine.lastSeenAtIso = now;

  saveLicensingStore(store, storePath);
  return buildPublicLicenseStatus(params, storePath);
}

export function invalidateFreeLaunchKey(
  params: { reason?: string; adminEmail?: string },
  storePath = defaultStorePath()
): LicensingStore {
  const store = loadLicensingStore(storePath);
  const now = new Date().toISOString();
  const reason =
    (params.reason || '').trim().slice(0, 240) ||
    'Free launch promo window closed. Single-machine Paystack key now required.';

  store.config.freeLaunchEnabled = false;
  store.config.freeLaunchKeyInvalidated = true;
  store.config.showPromoKeyHint = false;
  store.config.invalidatedAtIso = now;
  store.config.invalidatedReason = reason;
  store.config.updatedAtIso = now;

  for (const lic of Object.values(store.licenses)) {
    if (lic.planType === 'free_launch') {
      lic.status = 'invalidated';
      lic.invalidatedAtIso = now;
    }
  }

  for (const machine of Object.values(store.machines)) {
    if (machine.planType === 'free_launch' && machine.status !== 'revoked') {
      machine.status = 'invalidated_key';
    }
  }

  saveLicensingStore(store, storePath);
  return store;
}

export function reactivateFreeLaunchKey(
  params: {
    newKeyCode?: string;
    showHint?: boolean;
    priceKes?: number;
    tierPricesKes?: Partial<LicenseTierPricing>;
    currency?: string;
  },
  storePath = defaultStorePath()
): LicensingStore {
  const store = loadLicensingStore(storePath);
  const now = new Date().toISOString();
  const nextKey = params.newKeyCode
    ? normalizeLicenseKey(params.newKeyCode)
    : store.config.freeLaunchKey;

  if (nextKey !== store.config.freeLaunchKey) {
    const oldLic = store.licenses[store.config.freeLaunchKey];
    if (oldLic && oldLic.planType === 'free_launch') {
      oldLic.status = 'invalidated';
      oldLic.invalidatedAtIso = now;
    }
    for (const machine of Object.values(store.machines)) {
      if (
        machine.planType === 'free_launch' &&
        machine.activeLicenseKey === store.config.freeLaunchKey &&
        machine.status !== 'revoked'
      ) {
        machine.status = 'invalidated_key';
      }
    }
  }

  store.config.freeLaunchKey = nextKey;
  store.config.freeLaunchEnabled = true;
  store.config.freeLaunchKeyInvalidated = false;
  store.config.invalidatedAtIso = null;
  store.config.invalidatedReason = null;
  store.config.showPromoKeyHint = typeof params.showHint === 'boolean' ? params.showHint : true;

  if (params.currency && /^[A-Za-z]{3}$/.test(params.currency.trim())) {
    store.config.currency = params.currency.trim().toUpperCase();
  }

  if (params.tierPricesKes) {
    if (
      typeof params.tierPricesKes.weekly === 'number' &&
      Number.isFinite(params.tierPricesKes.weekly) &&
      params.tierPricesKes.weekly >= 1
    ) {
      store.config.tierPricesKes.weekly = Math.round(params.tierPricesKes.weekly);
    }
    if (
      typeof params.tierPricesKes.monthly === 'number' &&
      Number.isFinite(params.tierPricesKes.monthly) &&
      params.tierPricesKes.monthly >= 1
    ) {
      store.config.tierPricesKes.monthly = Math.round(params.tierPricesKes.monthly);
    }
    if (
      typeof params.tierPricesKes.yearly === 'number' &&
      Number.isFinite(params.tierPricesKes.yearly) &&
      params.tierPricesKes.yearly >= 1
    ) {
      store.config.tierPricesKes.yearly = Math.round(params.tierPricesKes.yearly);
    }
  } else if (
    typeof params.priceKes === 'number' &&
    Number.isFinite(params.priceKes) &&
    params.priceKes >= 1
  ) {
    store.config.tierPricesKes.monthly = Math.round(params.priceKes);
  }
  store.config.priceKes = store.config.tierPricesKes.monthly;
  store.config.updatedAtIso = now;

  store.licenses[nextKey] = {
    licenseKey: nextKey,
    planType: 'free_launch',
    tier: 'free_launch',
    durationDays: null,
    expiresAtIso: null,
    status: 'active',
    maxMachines: 100000,
    boundMachineId: null,
    boundMachineLabel: null,
    ownerUid: null,
    customerEmailMasked: null,
    paystackReference: null,
    amountKes: 0,
    createdAtIso: store.licenses[nextKey]?.createdAtIso || now,
    activatedAtIso: store.licenses[nextKey]?.activatedAtIso || null,
    invalidatedAtIso: null,
    note: 'Active free launch key.',
  };

  for (const machine of Object.values(store.machines)) {
    if (
      machine.planType === 'free_launch' &&
      machine.activeLicenseKey === nextKey &&
      machine.status === 'invalidated_key'
    ) {
      machine.status = 'active';
    }
  }

  saveLicensingStore(store, storePath);
  return store;
}

export function updateMachineOrLicenseAdmin(
  params: {
    machineId?: string;
    machineStatus?: 'active' | 'revoked';
    licenseKey?: string;
    licenseStatus?: 'active' | 'invalidated';
  },
  storePath = defaultStorePath()
): LicensingStore {
  const store = loadLicensingStore(storePath);
  const now = new Date().toISOString();

  if (params.machineId && params.machineStatus) {
    const id = sanitizeMachineId(params.machineId);
    const machine = store.machines[id];
    if (!machine) {
      throw new LicensingError(404, 'machine_not_found', `Machine "${id}" not found.`);
    }
    if (params.machineStatus === 'revoked') {
      machine.status = 'revoked';
    } else if (!machine.activeLicenseKey) {
      machine.status = 'pending_key';
    } else {
      machine.status = 'active';
      evaluateMachineEntitlement(store, machine);
    }
  }

  if (params.licenseKey && params.licenseStatus) {
    const key = normalizeLicenseKey(params.licenseKey);
    const lic = store.licenses[key];
    if (!lic) {
      throw new LicensingError(404, 'license_not_found', `License "${key}" not found.`);
    }
    lic.status = params.licenseStatus;
    lic.invalidatedAtIso = params.licenseStatus === 'invalidated' ? now : null;
    for (const machine of Object.values(store.machines)) {
      if (machine.activeLicenseKey === key && machine.status !== 'revoked') {
        if (params.licenseStatus === 'invalidated') {
          machine.status = 'invalidated_key';
        } else {
          evaluateMachineEntitlement(store, machine);
        }
      }
    }
  }

  saveLicensingStore(store, storePath);
  return store;
}

export function issueManualSingleMachineKey(
  params: {
    targetMachineId?: string;
    tier?: PaidLicenseTier;
    note?: string;
    amountKes?: number;
  },
  storePath = defaultStorePath()
): { license: LicenseRecord; store: LicensingStore } {
  const store = loadLicensingStore(storePath);
  const now = new Date().toISOString();
  const tier = normalizePaidTier(params.tier);
  const durationDays = TIER_DURATIONS_DAYS[tier];
  const key = generateSingleMachineLicenseKey();
  const boundId = params.targetMachineId ? sanitizeMachineId(params.targetMachineId) : null;
  const targetMachine = boundId ? store.machines[boundId] : null;
  const expiresAtIso = boundId ? computeExpiryIso(now, durationDays) : null;
  const tierPrice = store.config.tierPricesKes[tier];

  const lic: LicenseRecord = {
    licenseKey: key,
    planType: 'paystack_single',
    tier,
    durationDays,
    expiresAtIso,
    status: 'active',
    maxMachines: 1,
    boundMachineId: boundId,
    boundMachineLabel: targetMachine?.machineLabel || null,
    ownerUid: targetMachine?.ownerUid || null,
    customerEmailMasked: null,
    paystackReference: 'ADMIN-ISSUED',
    amountKes:
      typeof params.amountKes === 'number' && Number.isFinite(params.amountKes)
        ? Math.max(0, Math.round(params.amountKes))
        : tierPrice,
    createdAtIso: now,
    activatedAtIso: boundId ? now : null,
    invalidatedAtIso: null,
    note: (
      params.note || `Admin-issued ${TIER_LABELS[tier]} (${durationDays} days) single-machine key`
    ).slice(0, 200),
  };

  store.licenses[key] = lic;
  if (targetMachine && targetMachine.status !== 'revoked') {
    targetMachine.activeLicenseKey = key;
    targetMachine.planType = 'paystack_single';
    targetMachine.licenseTier = tier;
    targetMachine.expiresAtIso = expiresAtIso;
    targetMachine.status = 'active';
    targetMachine.activationCount += 1;
    targetMachine.lastSeenAtIso = now;
  }

  saveLicensingStore(store, storePath);
  return { license: lic, store };
}

export async function initializePaystackCheckout(
  params: {
    machineId: string;
    machineLabel?: string;
    platform?: string;
    appVersion?: string;
    email: string;
    phoneNumber?: string;
    tier?: PaidLicenseTier;
    paymentMethod?: PaystackPaymentMethod;
    callbackBaseUrl?: string;
    ownerUid?: string | null;
  },
  storePath = defaultStorePath()
): Promise<PaystackOrderRecord> {
  const store = loadLicensingStore(storePath);
  const machine = upsertMachineHeartbeat(store, params);
  if (machine.status === 'revoked') {
    throw new LicensingError(403, 'machine_revoked', 'Revoked machines cannot purchase keys.');
  }

  const tier = normalizePaidTier(params.tier);
  const durationDays = TIER_DURATIONS_DAYS[tier];
  const paymentMethod = normalizePaymentMethod(params.paymentMethod);
  const email = normalizeCustomerEmail(params.email);
  const emailMasked = maskEmail(email);
  const normalizedPhone = normalizeOptionalPhone(params.phoneNumber);
  const phoneMasked = maskPhoneNumber(normalizedPhone);

  // Authoritative pricing resolved strictly server-side from catalog
  const amountKes = Math.max(1, Math.round(store.config.tierPricesKes[tier]));
  const currency = store.config.currency || getPaystackCurrency();
  const now = new Date().toISOString();

  const channels: Array<'card' | 'mobile_money'> =
    paymentMethod === 'card'
      ? ['card']
      : paymentMethod === 'mobile_money'
        ? ['mobile_money']
        : ['card', 'mobile_money'];
  const defaultChannel = paymentMethod === 'card' ? 'card' : paymentMethod === 'mobile_money' ? 'mobile_money' : 'card';

  if (!isPaystackConfigured()) {
    const reference = `SAND_PAY_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const order: PaystackOrderRecord = {
      reference,
      accessCode: `SAND_ACC_${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      authorizationUrl: null,
      machineId: machine.machineId,
      machineLabel: machine.machineLabel,
      platform: machine.platform,
      customerEmailMasked: emailMasked,
      phoneMasked,
      tier,
      durationDays,
      paymentMethod,
      channel: defaultChannel,
      currency,
      amountKes,
      status: 'pending',
      resultDesc: `Paystack Sandbox ${TIER_LABELS[tier]} (${currency} ${amountKes}) ready. Confirm below to simulate ${paymentMethod === 'card' ? 'Card' : paymentMethod === 'mobile_money' ? 'M-Pesa' : 'Card / M-Pesa'} payment.`,
      paystackTransactionId: null,
      issuedLicenseKey: null,
      isSandbox: true,
      createdAtIso: now,
      updatedAtIso: now,
    };
    store.paystackOrders[reference] = order;
    saveLicensingStore(store, storePath);
    return order;
  }

  const secretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  const reference = `CUT_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const callbackUrl =
    process.env.PAYSTACK_CALLBACK_URL?.trim() ||
    `${(params.callbackBaseUrl || process.env.APP_URL || '').replace(/\/+$/, '')}/api/license/paystack/callback`;

  const buildInitPayload = (chargeCurrency: string, chargeAmount: number, txRef: string) => ({
    email,
    amount: chargeAmount * 100, // Paystack amounts are in lowest currency subunit (cents/kobo)
    currency: chargeCurrency,
    reference: txRef,
    callback_url: callbackUrl,
    channels,
    metadata: {
      machine_id: machine.machineId,
      machine_label: machine.machineLabel,
      license_tier: tier,
      duration_days: durationDays,
      payment_method: paymentMethod,
      phone_masked: phoneMasked || '',
      requested_currency: currency,
      requested_amount: amountKes,
      custom_fields: [
        {
          display_name: 'License Plan',
          variable_name: 'license_plan',
          value: `${TIER_LABELS[tier]} (${durationDays} days · 1 Machine)`,
        },
        {
          display_name: 'Machine ID',
          variable_name: 'machine_id',
          value: machine.machineId,
        },
        ...(normalizedPhone
          ? [
              {
                display_name: 'Mobile Money Phone',
                variable_name: 'mpesa_phone',
                value: normalizedPhone,
              },
            ]
          : []),
      ],
    },
  });

  const callPaystackInitialize = async (payload: Record<string, unknown>) => {
    const res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const rawText = await res.text();
    let parsed: {
      status?: boolean;
      message?: string;
      data?: {
        authorization_url?: string;
        access_code?: string;
        reference?: string;
      };
    } = {};
    try {
      parsed = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new LicensingError(
        502,
        'paystack_invalid_response',
        `Paystack returned a non-JSON response (HTTP ${res.status}).`
      );
    }
    return { res, data: parsed };
  };

  let chargedCurrency = currency;
  let chargedAmount = amountKes;
  let fallbackConvertedNote: string | null = null;
  let initAttempt = await callPaystackInitialize(
    buildInitPayload(chargedCurrency, chargedAmount, reference)
  );

  if (
    (!initAttempt.res.ok || !initAttempt.data.status || !initAttempt.data.data?.authorization_url) &&
    chargedCurrency !== 'KES' &&
    /currency not supported|invalid currency|unsupported currency/i.test(
      String(initAttempt.data.message || '')
    )
  ) {
    const usdToKesRate = parsePositiveIntEnv('PAYSTACK_USD_TO_KES_RATE', 130);
    const convertedKes =
      chargedCurrency === 'USD'
        ? Math.max(100, Math.round(amountKes * usdToKesRate))
        : Math.max(100, amountKes);
    const retryRef = `CUT_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const retryAttempt = await callPaystackInitialize(
      buildInitPayload('KES', convertedKes, retryRef)
    );
    if (retryAttempt.res.ok && retryAttempt.data.status && retryAttempt.data.data?.authorization_url) {
      initAttempt = retryAttempt;
      chargedCurrency = 'KES';
      chargedAmount = convertedKes;
      fallbackConvertedNote = `Paystack merchant settles in KES — checkout initialized at KES ${convertedKes.toLocaleString()} (~${currency} ${amountKes}). Visa, Mastercard & M-Pesa accepted.`;
    }
  }

  if (
    !initAttempt.res.ok ||
    !initAttempt.data.status ||
    !initAttempt.data.data?.authorization_url
  ) {
    throw new LicensingError(
      502,
      'paystack_init_failed',
      initAttempt.data.message ||
        `Paystack checkout initialization failed (HTTP ${initAttempt.res.status}).`
    );
  }

  const resolvedRef = initAttempt.data.data.reference || reference;
  const order: PaystackOrderRecord = {
    reference: resolvedRef,
    accessCode: initAttempt.data.data.access_code || null,
    authorizationUrl: initAttempt.data.data.authorization_url,
    machineId: machine.machineId,
    machineLabel: machine.machineLabel,
    platform: machine.platform,
    customerEmailMasked: emailMasked,
    phoneMasked,
    tier,
    durationDays,
    paymentMethod,
    channel: defaultChannel,
    currency: chargedCurrency,
    amountKes: chargedAmount,
    status: 'pending',
    resultDesc:
      fallbackConvertedNote ||
      `Paystack ${TIER_LABELS[tier]} checkout ready (${chargedCurrency} ${chargedAmount}). Pay with ${
        paymentMethod === 'card'
          ? 'Visa / Mastercard'
          : paymentMethod === 'mobile_money'
            ? 'M-Pesa / Airtel Money'
            : 'Card, M-Pesa, or Airtel Money'
      }.`,
    paystackTransactionId: null,
    issuedLicenseKey: null,
    isSandbox: false,
    createdAtIso: now,
    updatedAtIso: now,
  };
  store.paystackOrders[resolvedRef] = order;
  saveLicensingStore(store, storePath);
  return order;
}

export function completePaystackOrderAndMintSingleMachineKey(
  params: {
    reference: string;
    success: boolean;
    channel?: string;
    paystackTransactionId?: string | null;
    resultDesc?: string;
    paidAmountSubunit?: number;
    paidCurrency?: string;
  },
  storePath = defaultStorePath()
): { order: PaystackOrderRecord; license: LicenseRecord | null; status: PublicLicenseStatus } {
  const store = loadLicensingStore(storePath);
  const order = store.paystackOrders[params.reference];
  if (!order) {
    throw new LicensingError(404, 'order_not_found', 'Paystack checkout reference was not found.');
  }

  const now = new Date().toISOString();
  if (order.status === 'paid' && order.issuedLicenseKey) {
    const existingLic = store.licenses[order.issuedLicenseKey] || null;
    return {
      order,
      license: existingLic,
      status: buildPublicLicenseStatus({ machineId: order.machineId }, storePath),
    };
  }

  if (params.success) {
    if (
      typeof params.paidAmountSubunit === 'number' &&
      (!Number.isFinite(params.paidAmountSubunit) || params.paidAmountSubunit < order.amountKes * 100)
    ) {
      throw new LicensingError(
        400,
        'amount_mismatch',
        `Paid amount subunit (${params.paidAmountSubunit}) is less than required ${order.amountKes * 100}.`
      );
    }
    if (
      typeof params.paidCurrency === 'string' &&
      params.paidCurrency.trim() &&
      params.paidCurrency.trim().toUpperCase() !== order.currency.toUpperCase()
    ) {
      throw new LicensingError(
        400,
        'currency_mismatch',
        `Paid currency (${params.paidCurrency}) does not match expected ${order.currency}.`
      );
    }
  }

  if (!params.success) {
    order.status = 'failed';
    order.resultDesc = (params.resultDesc || 'Paystack transaction failed or was cancelled.').slice(
      0,
      240
    );
    order.updatedAtIso = now;
    saveLicensingStore(store, storePath);
    return {
      order,
      license: null,
      status: buildPublicLicenseStatus({ machineId: order.machineId }, storePath),
    };
  }

  const tier: PaidLicenseTier =
    order.tier === 'weekly' || order.tier === 'monthly' || order.tier === 'yearly'
      ? order.tier
      : 'monthly';
  const durationDays = order.durationDays || TIER_DURATIONS_DAYS[tier];
  const expiresAtIso = computeExpiryIso(now, durationDays);
  const issuedKey = generateSingleMachineLicenseKey();
  const machine = store.machines[order.machineId];

  const license: LicenseRecord = {
    licenseKey: issuedKey,
    planType: 'paystack_single',
    tier,
    durationDays,
    expiresAtIso,
    status: 'active',
    maxMachines: 1,
    boundMachineId: order.machineId,
    boundMachineLabel: machine?.machineLabel || order.machineLabel,
    ownerUid: machine?.ownerUid || null,
    customerEmailMasked: order.customerEmailMasked,
    paystackReference: order.reference,
    amountKes: order.amountKes,
    createdAtIso: now,
    activatedAtIso: now,
    invalidatedAtIso: null,
    note: `Paid via Paystack (${TIER_LABELS[tier]}, ${order.reference}) — 1 machine (${order.machineId}), valid until ${new Date(expiresAtIso).toLocaleDateString()}.`,
  };
  store.licenses[issuedKey] = license;

  if (machine && machine.status !== 'revoked') {
    machine.activeLicenseKey = issuedKey;
    machine.planType = 'paystack_single';
    machine.licenseTier = tier;
    machine.expiresAtIso = expiresAtIso;
    machine.status = 'active';
    machine.activationCount += 1;
    machine.lastSeenAtIso = now;
  }

  order.status = 'paid';
  order.channel = (params.channel || order.channel || 'card').slice(0, 40);
  order.paystackTransactionId = params.paystackTransactionId || order.paystackTransactionId;
  order.issuedLicenseKey = issuedKey;
  order.resultDesc = `Payment confirmed (${order.reference}). ${TIER_LABELS[tier]} activated until ${new Date(expiresAtIso).toLocaleDateString()}.`;
  order.updatedAtIso = now;

  saveLicensingStore(store, storePath);
  return {
    order,
    license,
    status: buildPublicLicenseStatus({ machineId: order.machineId }, storePath),
  };
}

export async function verifyPaystackCheckoutOrder(
  reference: string,
  storePath = defaultStorePath()
): Promise<{ order: PaystackOrderRecord; status: PublicLicenseStatus }> {
  const store = loadLicensingStore(storePath);
  const order = store.paystackOrders[reference];
  if (!order) {
    throw new LicensingError(404, 'order_not_found', 'Paystack checkout order not found.');
  }

  if (order.status === 'pending' && !order.isSandbox && isPaystackConfigured()) {
    const secretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: {
          Authorization: `Bearer ${secretKey}`,
        },
      }
    );
    if (res.ok) {
      const rawVerify = await res.text();
      let payload: {
        status?: boolean;
        data?: {
          id?: number | string;
          status?: string;
          amount?: number;
          currency?: string;
          channel?: string;
          gateway_response?: string;
        };
      } = {};
      try {
        payload = rawVerify ? JSON.parse(rawVerify) : {};
      } catch {
        payload = {};
      }
      const tx = payload.data;
      if (payload.status && tx) {
        const txStatus = String(tx.status || '').toLowerCase();
        const txCurrency = String(tx.currency || '').toUpperCase();
        const txAmount = Number(tx.amount || 0);
        if (
          txStatus === 'success' &&
          txAmount >= order.amountKes * 100 &&
          txCurrency === order.currency.toUpperCase()
        ) {
          const completed = completePaystackOrderAndMintSingleMachineKey(
            {
              reference,
              success: true,
              channel: tx.channel || order.channel || 'card',
              paystackTransactionId: tx.id ? String(tx.id) : null,
              resultDesc: tx.gateway_response || 'Verified via Paystack',
              paidAmountSubunit: txAmount,
              paidCurrency: txCurrency,
            },
            storePath
          );
          return { order: completed.order, status: completed.status };
        }
        if (txStatus === 'failed' || txStatus === 'abandoned') {
          const failed = completePaystackOrderAndMintSingleMachineKey(
            {
              reference,
              success: false,
              resultDesc: tx.gateway_response || `Transaction ${txStatus}`,
            },
            storePath
          );
          return { order: failed.order, status: failed.status };
        }
      }
    }
  }

  return {
    order,
    status: buildPublicLicenseStatus({ machineId: order.machineId }, storePath),
  };
}

export function verifyPaystackWebhookSignature(
  rawBody: Buffer | string | undefined,
  signatureHeader: string | undefined
): boolean {
  const secretKey = String(process.env.PAYSTACK_SECRET_KEY || '').trim();
  const signature = String(signatureHeader || '').trim().toLowerCase();
  if (!secretKey || !rawBody || !signature) return false;
  const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(signature, 'utf8'));
}

export function getAdminLicensingOverview(storePath = defaultStorePath()) {
  const store = loadLicensingStore(storePath);
  return {
    config: store.config,
    plans: buildLicensePlans(store.config),
    summary: computeLicensingSummary(store),
    machines: Object.values(store.machines).sort((a, b) =>
      b.lastSeenAtIso.localeCompare(a.lastSeenAtIso)
    ),
    licenses: Object.values(store.licenses).sort((a, b) =>
      b.createdAtIso.localeCompare(a.createdAtIso)
    ),
    paystackOrders: Object.values(store.paystackOrders)
      .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
      .slice(0, 50),
    paystackConfigured: isPaystackConfigured(),
  };
}

const verifiedAdminCache = new Map<string, { email: string; expiresAtMs: number }>();

function getFirebaseClientApiKey(): string {
  const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
  const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { apiKey?: string };
  if (!parsed.apiKey) {
    throw new LicensingError(500, 'firebase_config_missing', 'Firebase client apiKey missing.');
  }
  return parsed.apiKey;
}

export async function verifyFirebaseAdminBearerToken(authHeader: string | undefined): Promise<{
  email: string;
}> {
  const raw = String(authHeader || '').trim();
  if (!raw.startsWith('Bearer ')) {
    throw new LicensingError(401, 'unauthorized', 'Sign in as admin to manage licensing.');
  }
  const idToken = raw.slice(7).trim();
  if (!idToken) {
    throw new LicensingError(401, 'unauthorized', 'Missing Firebase ID token.');
  }

  const tokenDigest = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = verifiedAdminCache.get(tokenDigest);
  if (cached && cached.expiresAtMs > Date.now()) {
    return { email: cached.email };
  }

  const apiKey = getFirebaseClientApiKey();
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  if (!res.ok) {
    throw new LicensingError(401, 'invalid_token', 'Firebase admin session expired or invalid.');
  }
  const payload = (await res.json()) as {
    users?: Array<{ email?: string; emailVerified?: boolean }>;
  };
  const user = payload.users?.[0];
  const email = String(user?.email || '').trim().toLowerCase();
  if (!user || !user.emailVerified || email !== ADMIN_EMAIL) {
    throw new LicensingError(
      403,
      'forbidden',
      `Admin access is restricted to verified ${ADMIN_EMAIL}.`
    );
  }

  verifiedAdminCache.set(tokenDigest, { email, expiresAtMs: Date.now() + 60_000 });
  return { email };
}
