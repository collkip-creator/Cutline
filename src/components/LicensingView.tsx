import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  KeyRound,
  Laptop,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import {
  DEFAULT_DEV_APP_URL,
  DEFAULT_SHARED_APP_URL,
  getCloudAppUrl,
  isTauriRuntime,
  setCloudAppUrl,
} from '../lib/api';
import {
  LICENSE_ADMIN_EMAIL,
  classifyFirebaseAuthError,
  isVerifiedLicenseAdmin,
  signInWithGoogleForSocial,
  signOutFirebase,
  subscribeAuthUser,
} from '../lib/firebase';
import {
  activateMachineLicenseKey,
  adminInvalidateFreeKey,
  adminIssueSingleMachineKey,
  adminReactivateFreeKey,
  adminUpdateMachineOrLicense,
  confirmPaystackSandboxCheckout,
  fetchAdminLicensingOverview,
  initializePaystackPurchase,
  verifyPaystackOrderStatus,
} from '../lib/licensing';
import type {
  AdminLicensingOverview,
  LicensePlanOption,
  PaidLicenseTier,
  PaystackCheckoutOrder,
  PaystackPaymentMethod,
  PublicLicenseStatusResponse,
} from '../types';

interface LicensingViewProps {
  licenseStatus: PublicLicenseStatusResponse | null;
  isLoadingStatus: boolean;
  cloudSyncNotice?: string | null;
  onRefreshStatus: () => Promise<void>;
  onStatusUpdated: (next: PublicLicenseStatusResponse) => void;
  onReturnToStudio?: () => void;
}

const DEFAULT_PLANS: LicensePlanOption[] = [
  {
    tier: 'weekly',
    label: '1 Week Pass',
    durationDays: 7,
    priceKes: 150,
    description: '7 days · 1 machine',
  },
  {
    tier: 'monthly',
    label: '1 Month Pass',
    durationDays: 30,
    priceKes: 500,
    description: '30 days · 1 machine',
  },
  {
    tier: 'yearly',
    label: '1 Year Pass',
    durationDays: 365,
    priceKes: 5000,
    description: '365 days · Best value',
  },
];

function formatTierName(tier: string | null | undefined): string {
  if (tier === 'weekly') return '1 Week Pass';
  if (tier === 'monthly') return '1 Month Pass';
  if (tier === 'yearly') return '1 Year Pass';
  if (tier === 'free_launch') return 'Free Launch';
  return 'Standard Pass';
}

export const LicensingView: React.FC<LicensingViewProps> = ({
  licenseStatus,
  isLoadingStatus,
  cloudSyncNotice,
  onRefreshStatus,
  onStatusUpdated,
  onReturnToStudio,
}) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [isActivating, setIsActivating] = useState(false);

  const [selectedTier, setSelectedTier] = useState<PaidLicenseTier>('monthly');
  const [paymentMethod, setPaymentMethod] = useState<PaystackPaymentMethod>('all');
  const [emailInput, setEmailInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [isStartingPaystack, setIsStartingPaystack] = useState(false);
  const [activeOrder, setActiveOrder] = useState<PaystackCheckoutOrder | null>(null);
  const [isVerifyingOrder, setIsVerifyingOrder] = useState(false);
  const [isConfirmingSandbox, setIsConfirmingSandbox] = useState(false);

  const [adminOverview, setAdminOverview] = useState<AdminLicensingOverview | null>(null);
  const [isLoadingAdmin, setIsLoadingAdmin] = useState(false);
  const [isAdminActionPending, setIsAdminActionPending] = useState(false);
  const [invalidateReason, setInvalidateReason] = useState(
    'Free launch promo window has ended. Choose a 1-Week, 1-Month, or 1-Year Paystack license.'
  );
  const [rotateKeyInput, setRotateKeyInput] = useState('CUTLINE-FREE-2026');
  const [currencyInput, setCurrencyInput] = useState<'KES' | 'USD'>(
    licenseStatus?.config.currency === 'USD' ? 'USD' : 'KES'
  );
  const [weeklyKesInput, setWeeklyKesInput] = useState('150');
  const [monthlyKesInput, setMonthlyKesInput] = useState('500');
  const [yearlyKesInput, setYearlyKesInput] = useState('5000');
  const [manualMintTier, setManualMintTier] = useState<PaidLicenseTier>('monthly');
  const [manualBindMachineId, setManualBindMachineId] = useState('');
  const [machineFilter, setMachineFilter] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [cloudUrlInput, setCloudUrlInput] = useState(() => getCloudAppUrl());
  const [showCloudHostConfig, setShowCloudHostConfig] = useState(() => Boolean(cloudSyncNotice));

  const isAdmin = isVerifiedLicenseAdmin(firebaseUser);

  useEffect(() => {
    if (cloudSyncNotice) {
      setShowCloudHostConfig(true);
      setCloudUrlInput(getCloudAppUrl());
    }
  }, [cloudSyncNotice]);

  useEffect(() => {
    const unsub = subscribeAuthUser((u) => {
      setFirebaseUser(u);
      if (u?.email && !emailInput) {
        setEmailInput(u.email);
      }
    });
    return () => unsub();
  }, []);

  const loadAdminOverview = async () => {
    if (!isAdmin) return;
    setIsLoadingAdmin(true);
    try {
      const overview = await fetchAdminLicensingOverview();
      setAdminOverview(overview);
      setRotateKeyInput(overview.config.freeLaunchKey);
      setCurrencyInput(overview.config.currency === 'USD' ? 'USD' : 'KES');
      setWeeklyKesInput(String(overview.config.tierPricesKes.weekly));
      setMonthlyKesInput(String(overview.config.tierPricesKes.monthly));
      setYearlyKesInput(String(overview.config.tierPricesKes.yearly));
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to load admin licensing overview.',
      });
    } finally {
      setIsLoadingAdmin(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void loadAdminOverview();
    } else {
      setAdminOverview(null);
    }
  }, [isAdmin, firebaseUser?.uid]);

  // Poll pending live Paystack checkout orders automatically every 3s
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== 'pending' || activeOrder.isSandbox) return;
    const interval = setInterval(async () => {
      try {
        const res = await verifyPaystackOrderStatus(activeOrder.reference);
        setActiveOrder(res.order);
        if (res.status) {
          onStatusUpdated(res.status);
        }
        if (res.order.status === 'paid') {
          setFeedback({
            kind: 'info',
            text: `Paystack payment confirmed! ${formatTierName(res.order.tier)} key ${res.order.issuedLicenseKey} is now active on this machine.`,
          });
          if (isAdmin) void loadAdminOverview();
        } else if (res.order.status === 'failed') {
          setFeedback({
            kind: 'error',
            text: res.order.resultDesc || 'Paystack payment was not completed.',
          });
        }
      } catch {
        // Ignore transient polling failures
      }
    }, 3000);
    return () => clearInterval(interval);
  }, [activeOrder?.reference, activeOrder?.status, activeOrder?.isSandbox]);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(text);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleApplyCloudHost = async (nextUrl: string) => {
    const updated = setCloudAppUrl(nextUrl);
    setCloudUrlInput(updated);
    setFeedback({
      kind: 'info',
      text: `Cloud backend URL set to ${updated}. Reconnecting...`,
    });
    await onRefreshStatus();
  };

  const handleActivateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseKeyInput.trim()) return;
    setIsActivating(true);
    setFeedback(null);
    try {
      const updated = await activateMachineLicenseKey(licenseKeyInput);
      onStatusUpdated(updated);
      setLicenseKeyInput('');
      setFeedback({
        kind: 'info',
        text: `Machine "${updated.machine.machineId}" activated (${
          updated.machine.planType === 'paystack_single'
            ? `Paystack · ${formatTierName(updated.machine.licenseTier)}`
            : 'Free Launch Key'
        }).`,
      });
      if (isAdmin) void loadAdminOverview();
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'License activation failed.',
      });
    } finally {
      setIsActivating(false);
    }
  };

  const handleStartPaystackCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim()) return;
    setIsStartingPaystack(true);
    setFeedback(null);
    try {
      const order = await initializePaystackPurchase({
        email: emailInput,
        phoneNumber: paymentMethod === 'card' ? undefined : phoneInput.trim() || undefined,
        tier: selectedTier,
        paymentMethod,
      });
      setActiveOrder(order);
      setFeedback({
        kind: 'info',
        text: order.isSandbox
          ? `Paystack Sandbox ${formatTierName(order.tier)} (${order.currency} ${order.amountKes}) initialized. Simulate Card or M-Pesa confirmation below to mint your key.`
          : order.resultDesc,
      });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to initialize Paystack checkout.',
      });
    } finally {
      setIsStartingPaystack(false);
    }
  };

  const handleManualVerifyPaystack = async () => {
    if (!activeOrder) return;
    setIsVerifyingOrder(true);
    setFeedback(null);
    try {
      const res = await verifyPaystackOrderStatus(activeOrder.reference);
      setActiveOrder(res.order);
      if (res.status) {
        onStatusUpdated(res.status);
      }
      if (res.order.status === 'paid' && res.order.issuedLicenseKey) {
        setFeedback({
          kind: 'info',
          text: `Payment verified (${res.order.reference}). ${formatTierName(res.order.tier)} key ${res.order.issuedLicenseKey} is locked to ${res.order.machineId}.`,
        });
        if (isAdmin) void loadAdminOverview();
      } else if (res.order.status === 'failed') {
        setFeedback({ kind: 'error', text: res.order.resultDesc });
      } else {
        setFeedback({
          kind: 'info',
          text: 'Payment is still pending confirmation from Paystack.',
        });
      }
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to verify Paystack transaction.',
      });
    } finally {
      setIsVerifyingOrder(false);
    }
  };

  const handleSandboxConfirm = async (
    cancelled = false,
    channel: 'card' | 'mobile_money' = 'card'
  ) => {
    if (!activeOrder) return;
    setIsConfirmingSandbox(true);
    setFeedback(null);
    try {
      const res = await confirmPaystackSandboxCheckout(activeOrder.reference, cancelled, channel);
      setActiveOrder(res.order);
      if (res.status) {
        onStatusUpdated(res.status);
      }
      if (!cancelled && res.order.issuedLicenseKey) {
        setFeedback({
          kind: 'info',
          text: `Payment verified via ${channel === 'card' ? 'Card' : 'M-Pesa'} (${res.order.reference}). Issued ${formatTierName(res.order.tier)} key ${res.order.issuedLicenseKey} locked to ${res.order.machineId}.`,
        });
        if (isAdmin) void loadAdminOverview();
      } else {
        setFeedback({ kind: 'error', text: res.order.resultDesc });
      }
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Sandbox confirmation failed.',
      });
    } finally {
      setIsConfirmingSandbox(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setFeedback(null);
    try {
      await signInWithGoogleForSocial();
    } catch (err) {
      const classified = classifyFirebaseAuthError(err);
      setFeedback({ kind: 'error', text: classified.message });
    }
  };

  const handleInvalidateFreeLaunch = async () => {
    setIsAdminActionPending(true);
    setFeedback(null);
    try {
      const next = await adminInvalidateFreeKey(invalidateReason);
      setAdminOverview(next);
      await onRefreshStatus();
      setFeedback({
        kind: 'info',
        text: 'Free launch key has been invalidated across all installed machines. Users must now purchase a Weekly, Monthly, or Yearly single-machine key.',
      });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to invalidate free launch key.',
      });
    } finally {
      setIsAdminActionPending(false);
    }
  };

  const handleReactivateFreeLaunch = async () => {
    setIsAdminActionPending(true);
    setFeedback(null);
    try {
      const next = await adminReactivateFreeKey({
        newKeyCode: rotateKeyInput.trim() || 'CUTLINE-FREE-2026',
        showHint: true,
        currency: currencyInput,
        tierPricesKes: {
          weekly: Number(weeklyKesInput) || (currencyInput === 'USD' ? 2 : 150),
          monthly: Number(monthlyKesInput) || (currencyInput === 'USD' ? 4 : 500),
          yearly: Number(yearlyKesInput) || (currencyInput === 'USD' ? 38 : 5000),
        },
      });
      setAdminOverview(next);
      await onRefreshStatus();
      setFeedback({
        kind: 'info',
        text: `Updated launch key "${next.config.freeLaunchKey}" and ${next.config.currency} pricing (1W: ${next.config.tierPricesKes.weekly}, 1M: ${next.config.tierPricesKes.monthly}, 1Y: ${next.config.tierPricesKes.yearly}).`,
      });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to update free launch configuration.',
      });
    } finally {
      setIsAdminActionPending(false);
    }
  };

  const handleIssueManualKey = async () => {
    setIsAdminActionPending(true);
    setFeedback(null);
    try {
      const res = await adminIssueSingleMachineKey({
        targetMachineId: manualBindMachineId.trim() || undefined,
        tier: manualMintTier,
      });
      setAdminOverview(res.overview);
      setManualBindMachineId('');
      await onRefreshStatus();
      setFeedback({
        kind: 'info',
        text: `Issued ${formatTierName(res.license.tier)} single-machine key: ${res.license.licenseKey}${
          res.license.boundMachineId
            ? ` (bound to ${res.license.boundMachineId})`
            : ' (timer starts on 1st machine activation)'
        }`,
      });
    } catch (err: any) {
      setFeedback({
        kind: 'error',
        text: err?.message || 'Failed to issue single-machine key.',
      });
    } finally {
      setIsAdminActionPending(false);
    }
  };

  const handleToggleMachineRevoke = async (machineId: string, currentlyRevoked: boolean) => {
    setIsAdminActionPending(true);
    setFeedback(null);
    try {
      const next = await adminUpdateMachineOrLicense({
        machineId,
        machineStatus: currentlyRevoked ? 'active' : 'revoked',
      });
      setAdminOverview(next);
      await onRefreshStatus();
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || 'Failed to update machine status.' });
    } finally {
      setIsAdminActionPending(false);
    }
  };

  const handleToggleLicenseKeyStatus = async (licenseKey: string, currentlyInvalidated: boolean) => {
    setIsAdminActionPending(true);
    setFeedback(null);
    try {
      const next = await adminUpdateMachineOrLicense({
        licenseKey,
        licenseStatus: currentlyInvalidated ? 'active' : 'invalidated',
      });
      setAdminOverview(next);
      await onRefreshStatus();
    } catch (err: any) {
      setFeedback({ kind: 'error', text: err?.message || 'Failed to update license status.' });
    } finally {
      setIsAdminActionPending(false);
    }
  };

  const summary = adminOverview?.summary || licenseStatus?.summary;
  const plans = adminOverview?.plans || licenseStatus?.config.plans || DEFAULT_PLANS;
  const currency = adminOverview?.config.currency || licenseStatus?.config.currency || 'KES';
  const activePlan = plans.find((p) => p.tier === selectedTier) || plans[1] || DEFAULT_PLANS[1];

  const filteredMachines = (adminOverview?.machines || []).filter((m) => {
    const q = machineFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      m.machineId.toLowerCase().includes(q) ||
      m.machineLabel.toLowerCase().includes(q) ||
      (m.activeLicenseKey || '').toLowerCase().includes(q) ||
      m.platform.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      {/* Top Status & Machine Counter Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-[#111724] border border-slate-800/90 rounded-lg p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Machines Installed</span>
            <Laptop className="w-3.5 h-3.5 text-blue-400" />
          </div>
          <div className="mt-2 text-2xl font-display font-bold text-white tabular-nums">
            {summary?.totalMachines ?? '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            Unique machine IDs tracked
          </div>
        </div>

        <div className="bg-[#111724] border border-slate-800/90 rounded-lg p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Active Machines</span>
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-display font-bold text-emerald-300 tabular-nums">
            {summary?.activeMachines ?? '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
            {summary ? `${summary.freeKeyMachines} free · ${summary.paidMachines} paid` : 'Checking...'}
          </div>
        </div>

        <div className="bg-[#111724] border border-slate-800/90 rounded-lg p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Expired / Invalidated</span>
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
          </div>
          <div className="mt-2 text-2xl font-display font-bold text-amber-300 tabular-nums">
            {summary
              ? summary.expiredMachines + summary.invalidatedMachines + summary.pendingMachines
              : '—'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
            {summary
              ? `${summary.expiredMachines} expired · ${summary.invalidatedMachines} revoked · ${summary.pendingMachines} awaiting`
              : 'Checking...'}
          </div>
        </div>

        <div className="bg-[#111724] border border-slate-800/90 rounded-lg p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Plans (Card & M-Pesa)</span>
            <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
          </div>
          <div className="mt-2 text-sm font-display font-bold text-white">
            {licenseStatus?.config.freeLaunchKeyInvalidated
              ? 'Paid Passes Required'
              : 'Free Launch Window Open'}
          </div>
          <div className="mt-1 text-[11px] font-mono text-slate-400">
            {plans.map((p) => `${p.durationDays}d:${p.priceKes}`).join(' · ')} {currency}
          </div>
        </div>
      </div>

      {(isTauriRuntime || cloudSyncNotice) && (
        <div
          className={`rounded-lg border p-4 space-y-3 text-xs ${
            cloudSyncNotice
              ? 'bg-amber-950/30 border-amber-500/40 text-amber-100'
              : 'bg-[#111724] border-slate-800/90 text-slate-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-semibold flex items-center gap-2">
                <AlertTriangle
                  className={`w-3.5 h-3.5 ${cloudSyncNotice ? 'text-amber-300' : 'text-blue-400'}`}
                />
                {cloudSyncNotice
                  ? 'Desktop Offline / Local License Mode Active'
                  : 'Cutline Cloud Licensing Backend'}
              </div>
              <p className="text-[11px] text-slate-300">
                {cloudSyncNotice
                  ? `${cloudSyncNotice} Installed desktop builds must point to the public Shared App URL (ais-pre), not the browser-authenticated dev preview (ais-dev).`
                  : `Connected host: ${getCloudAppUrl()}`}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {getCloudAppUrl() !== DEFAULT_SHARED_APP_URL && (
                <button
                  type="button"
                  disabled={isLoadingStatus}
                  onClick={() => void handleApplyCloudHost(DEFAULT_SHARED_APP_URL)}
                  className="px-2.5 py-1.5 text-[11px] font-semibold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded"
                >
                  Use Shared URL (Recommended)
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCloudHostConfig((v) => !v)}
                className="px-2.5 py-1.5 text-[11px] font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded"
              >
                {showCloudHostConfig ? 'Hide Host Settings' : 'Configure Host'}
              </button>
            </div>
          </div>

          {showCloudHostConfig && (
            <div className="pt-2.5 border-t border-slate-800/80 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-300">
                  Cloud App URL for Licensing &amp; Paystack Checkout
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleApplyCloudHost(DEFAULT_SHARED_APP_URL)}
                    className="px-2 py-0.5 text-[11px] bg-blue-600/80 hover:bg-blue-500 text-white rounded"
                  >
                    Use Shared URL (Recommended)
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApplyCloudHost(DEFAULT_DEV_APP_URL)}
                    className="px-2 py-0.5 text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-300 rounded"
                  >
                    Use Dev URL
                  </button>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  type="url"
                  value={cloudUrlInput}
                  onChange={(e) => setCloudUrlInput(e.target.value)}
                  placeholder={DEFAULT_SHARED_APP_URL}
                  className="flex-1 bg-[#0B0F17] border border-slate-700 focus:border-blue-500 rounded px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none"
                />
                <button
                  type="button"
                  disabled={isLoadingStatus}
                  onClick={() => void handleApplyCloudHost(cloudUrlInput)}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded font-medium text-[11px]"
                >
                  Save &amp; Reconnect
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div
          className={`px-4 py-3 rounded-md border text-xs flex items-center justify-between gap-3 ${
            feedback.kind === 'error'
              ? 'bg-rose-950/35 border-rose-500/40 text-rose-200'
              : 'bg-emerald-950/35 border-emerald-500/40 text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-slate-300 hover:text-white shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Two-Column Machine Activation & Multi-Period Card / M-Pesa Paystack Checkout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left: Current Machine & Key Entry */}
        <section className="bg-[#111724] border border-slate-800/90 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-bold text-white flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-400" />
                This Machine Installation & Key Activation
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Every installation is tracked by its unique Machine ID and bound to a single-machine license period.
              </p>
            </div>
            <button
              type="button"
              disabled={isLoadingStatus}
              onClick={() => void onRefreshStatus()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingStatus ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Machine ID</span>
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono text-slate-100 truncate">
                  {licenseStatus?.machine.machineId || 'Detecting...'}
                </span>
                {licenseStatus?.machine.machineId && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(licenseStatus.machine.machineId)}
                    className="p-1 text-slate-400 hover:text-white bg-slate-800/70 rounded"
                    title="Copy Machine ID"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Device / Platform</span>
              <span className="font-mono text-slate-300">
                {licenseStatus
                  ? `${licenseStatus.machine.machineLabel} (${licenseStatus.machine.platform})`
                  : '—'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">License Status</span>
              {licenseStatus?.licensed ? (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-500/40 text-emerald-200 font-medium">
                  <CheckCircle2 className="w-3 h-3" />
                  {licenseStatus.machine.planType === 'paystack_single'
                    ? `Active · ${formatTierName(licenseStatus.machine.licenseTier)}`
                    : 'Active · Free Launch Key'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-rose-950/50 border border-rose-500/40 text-rose-200 font-medium">
                  {licenseStatus?.machine.status === 'expired' ? (
                    <Clock className="w-3 h-3" />
                  ) : (
                    <Lock className="w-3 h-3" />
                  )}
                  {licenseStatus?.machine.status === 'expired'
                    ? 'License Expired'
                    : licenseStatus?.machine.status === 'invalidated_key'
                      ? 'Free Launch Key Invalidated'
                      : licenseStatus?.machine.status === 'revoked'
                        ? 'Machine Revoked'
                        : 'Activation Required'}
                </span>
              )}
            </div>
            {licenseStatus?.machine.activeLicenseKey && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Active Key</span>
                <span className="font-mono text-blue-300">
                  {licenseStatus.machine.activeLicenseKey}
                </span>
              </div>
            )}
            {licenseStatus?.machine.expiresAtIso && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">Valid Until</span>
                <span className="font-mono text-slate-200">
                  {new Date(licenseStatus.machine.expiresAtIso).toLocaleString()}
                </span>
              </div>
            )}
            <div className="pt-1 border-t border-slate-800/80 text-[11px] text-slate-300">
              {licenseStatus?.reason || 'Checking installation license...'}
            </div>
          </div>

          {licenseStatus?.config.freeLaunchKeyHint && (
            <div className="bg-blue-950/30 border border-blue-500/35 rounded-md p-3 flex items-center justify-between gap-3 text-xs">
              <div>
                <div className="font-semibold text-blue-200">
                  Free Launch Phase Active — Everything Premium Included
                </div>
                <div className="text-[11px] text-slate-300 mt-0.5">
                  Enter launch key{' '}
                  <span className="font-mono font-semibold text-white">
                    {licenseStatus.config.freeLaunchKeyHint}
                  </span>{' '}
                  to unlock all premium features (1080p Full HD, Stream Copy, unlimited video/URL imports &amp; AI clips).
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLicenseKeyInput(licenseStatus.config.freeLaunchKeyHint || '')}
                className="px-2.5 py-1.5 text-[11px] font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded shrink-0"
              >
                Use Launch Key
              </button>
            </div>
          )}

          {(licenseStatus?.config.freeLaunchKeyInvalidated ||
            licenseStatus?.machine.status === 'expired') &&
            !licenseStatus.licensed && (
            <div className="bg-amber-950/35 border border-amber-500/40 rounded-md p-3 text-xs text-amber-100 space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                {licenseStatus.machine.status === 'expired'
                  ? 'License Expired — Limited to 360p Clips (Imports Disabled)'
                  : 'Free Launch Ended — Limited to 360p Clips (Imports Disabled)'}
              </div>
              <p className="text-[11px] text-amber-200/90">
                {licenseStatus.entitlements?.upgradeMessage ||
                  licenseStatus.config.invalidatedReason ||
                  'Select a 1-Week (KES 150), 1-Month (KES 500), or 1-Year (KES 5000) pass on the right and pay via Card or M-Pesa to restore imports & 720p/1080p HD exports.'}
              </p>
            </div>
          )}

          <form onSubmit={handleActivateSubmit} className="space-y-2.5">
            <label className="block text-xs font-medium text-slate-300">
              Enter License Key
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={licenseKeyInput}
                onChange={(e) => setLicenseKeyInput(e.target.value.toUpperCase())}
                placeholder="e.g. CUTLINE-FREE-2026 or CUTLINE-PK-XXXX-XXXX-XXXX"
                className="flex-1 bg-[#0B0F17] border border-slate-700 focus:border-blue-500 rounded px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 outline-none"
              />
              <button
                type="submit"
                disabled={isActivating || !licenseKeyInput.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white rounded whitespace-nowrap shrink-0"
              >
                {isActivating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Activate Machine
              </button>
            </div>
          </form>

          {licenseStatus?.licensed && onReturnToStudio && (
            <div className="pt-2 border-t border-slate-800/80 flex justify-end">
              <button
                type="button"
                onClick={onReturnToStudio}
                className="px-3.5 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded"
              >
                Continue to Clip Studio
              </button>
            </div>
          )}
        </section>

        {/* Right: Multi-Period Paystack Single-Machine Checkout (Card & M-Pesa) */}
        <section className="bg-[#111724] border border-slate-800/90 rounded-lg p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-display font-bold text-white flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-emerald-400" />
                Buy Single-Machine Key (Card & M-Pesa)
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Pick a license period and pay via Card (Visa/Mastercard) or Mobile Money (M-Pesa/Airtel) on Paystack.
              </p>
            </div>
            <span className="px-2.5 py-1 rounded bg-emerald-950/60 border border-emerald-500/40 text-xs font-mono font-bold text-emerald-300 shrink-0">
              {currency} {activePlan.priceKes}
            </span>
          </div>

          {/* 3-Tier Period Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              Select License Period
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {plans.map((plan) => {
                const isSelected = selectedTier === plan.tier;
                return (
                  <button
                    key={plan.tier}
                    type="button"
                    onClick={() => setSelectedTier(plan.tier)}
                    className={`text-left rounded-md border p-3 transition-colors ${
                      isSelected
                        ? 'bg-emerald-950/40 border-emerald-500 text-white'
                        : 'bg-[#0B0F17] border-slate-800 hover:border-slate-600 text-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold">{plan.label}</span>
                      {plan.tier === 'yearly' && (
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-950/80 border border-indigo-500/40 text-indigo-200">
                          SAVE
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-base font-display font-bold text-emerald-300 tabular-nums">
                      {currency} {plan.priceKes.toLocaleString()}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400 font-mono">
                      {plan.durationDays} days · 1 machine
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Payment Method Channel Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              Payment Method
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setPaymentMethod('all')}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border text-xs font-medium ${
                  paymentMethod === 'all'
                    ? 'bg-blue-950/40 border-blue-500 text-white'
                    : 'bg-[#0B0F17] border-slate-800 hover:border-slate-600 text-slate-300'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                Card & M-Pesa
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('card')}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border text-xs font-medium ${
                  paymentMethod === 'card'
                    ? 'bg-blue-950/40 border-blue-500 text-white'
                    : 'bg-[#0B0F17] border-slate-800 hover:border-slate-600 text-slate-300'
                }`}
              >
                <CreditCard className="w-3.5 h-3.5" />
                Card Only
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('mobile_money')}
                className={`flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border text-xs font-medium ${
                  paymentMethod === 'mobile_money'
                    ? 'bg-blue-950/40 border-blue-500 text-white'
                    : 'bg-[#0B0F17] border-slate-800 hover:border-slate-600 text-slate-300'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                M-Pesa Only
              </button>
            </div>
          </div>

          <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-3 space-y-1 text-xs text-slate-300">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Selected Pass</span>
              <span className="font-semibold text-white">
                {activePlan.label} ({activePlan.durationDays} days · 1 Machine)
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Gateway Mode</span>
              <span className="font-mono text-slate-200">
                {licenseStatus?.config.paystackMode === 'live'
                  ? 'Paystack Live (Card · M-Pesa · Airtel)'
                  : 'Paystack Sandbox Test Mode'}
              </span>
            </div>
          </div>

          <form onSubmit={handleStartPaystackCheckout} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Receipt Email Address (Required by Paystack)
              </label>
              <input
                type="email"
                required
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder="you@example.com"
                className="w-full bg-[#0B0F17] border border-slate-700 focus:border-emerald-500 rounded px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {paymentMethod !== 'card' && (
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="Optional M-Pesa Phone: 0712345678"
                  className="flex-1 min-w-[200px] bg-[#0B0F17] border border-slate-700 focus:border-emerald-500 rounded px-3 py-2 text-xs font-mono text-slate-100 placeholder:text-slate-500 outline-none"
                />
              )}
              <button
                type="submit"
                disabled={isStartingPaystack || !emailInput.trim()}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white rounded whitespace-nowrap ml-auto"
              >
                {isStartingPaystack && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Pay {currency} {activePlan.priceKes.toLocaleString()} ({activePlan.label})
              </button>
            </div>
          </form>

          {activeOrder && (
            <div className="bg-[#0B0F17] border border-slate-700 rounded-md p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white font-mono">
                  Ref: {activeOrder.reference} · {formatTierName(activeOrder.tier)} ({activeOrder.currency} {activeOrder.amountKes})
                </span>
                <span
                  className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                    activeOrder.status === 'paid'
                      ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                      : activeOrder.status === 'failed'
                        ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                        : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                  }`}
                >
                  {activeOrder.status.toUpperCase()}
                </span>
              </div>
              <p className="text-[11px] text-slate-300">{activeOrder.resultDesc}</p>

              {activeOrder.issuedLicenseKey && (
                <div className="bg-emerald-950/35 border border-emerald-500/40 rounded p-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-emerald-200">
                      Issued {formatTierName(activeOrder.tier)} Key ({activeOrder.durationDays} days · {activeOrder.reference})
                    </div>
                    <div className="font-mono font-bold text-sm text-white mt-0.5">
                      {activeOrder.issuedLicenseKey}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopy(activeOrder.issuedLicenseKey || '')}
                    className="px-2.5 py-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-white rounded border border-slate-700"
                  >
                    {copiedKey === activeOrder.issuedLicenseKey ? 'Copied' : 'Copy Key'}
                  </button>
                </div>
              )}

              {activeOrder.status === 'pending' && !activeOrder.isSandbox && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {activeOrder.authorizationUrl && (
                    <a
                      href={activeOrder.authorizationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Paystack Checkout (Card / M-Pesa)
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={isVerifyingOrder}
                    onClick={() => void handleManualVerifyPaystack()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 border border-slate-700 rounded"
                  >
                    {isVerifyingOrder && <Loader2 className="w-3 h-3 animate-spin" />}
                    Verify Payment Now
                  </button>
                </div>
              )}

              {activeOrder.status === 'pending' && activeOrder.isSandbox && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={isConfirmingSandbox}
                    onClick={() => void handleSandboxConfirm(false, 'card')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded"
                  >
                    {isConfirmingSandbox && <Loader2 className="w-3 h-3 animate-spin" />}
                    Simulate Card Paid
                  </button>
                  <button
                    type="button"
                    disabled={isConfirmingSandbox}
                    onClick={() => void handleSandboxConfirm(false, 'mobile_money')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded"
                  >
                    Simulate M-Pesa Paid
                  </button>
                  <button
                    type="button"
                    disabled={isConfirmingSandbox}
                    onClick={() => void handleSandboxConfirm(true)}
                    className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded"
                  >
                    Cancel Payment
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Admin Control Plane & Installed Machines Tracker */}
      <section className="bg-[#111724] border border-slate-800/90 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-display font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-400" />
              Licensing Admin Console & Machine Tracker
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Track all installed machines, configure 1-Week / 1-Month / 1-Year KES pricing, invalidate the free launch key, and audit Paystack keys.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {firebaseUser ? (
              <>
                <span className="text-xs font-mono text-slate-300">
                  {firebaseUser.email}
                </span>
                <button
                  type="button"
                  onClick={() => void signOutFirebase()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded"
                >
                  <LogOut className="w-3 h-3" />
                  Sign Out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                className="px-3.5 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded"
              >
                Admin Google Sign-In
              </button>
            )}
          </div>
        </div>

        {!firebaseUser ? (
          <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-4 text-xs text-slate-300">
            Sign in with Firebase Google Auth (<span className="font-mono text-slate-100">{LICENSE_ADMIN_EMAIL}</span>) to manage the free launch key lifecycle, multi-period pricing, and tracked machines.
          </div>
        ) : !isAdmin ? (
          <div className="bg-rose-950/30 border border-rose-500/35 rounded-md p-4 text-xs text-rose-200">
            Signed in as <span className="font-mono">{firebaseUser.email}</span>. Machine registry admin actions are restricted to verified owner <span className="font-mono">{LICENSE_ADMIN_EMAIL}</span>.
          </div>
        ) : (
          <div className="space-y-5">
            {/* Free Launch Key Kill Switch & Configuration */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    Free Launch Key Invalidation Switch
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded font-mono text-[11px] border ${
                      adminOverview?.config.freeLaunchKeyInvalidated
                        ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                        : 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                    }`}
                  >
                    {adminOverview?.config.freeLaunchKeyInvalidated ? 'INVALIDATED' : 'ACTIVE FREE LAUNCH'}
                  </span>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Notice shown to users after invalidating free launch key
                  </label>
                  <input
                    type="text"
                    value={invalidateReason}
                    onChange={(e) => setInvalidateReason(e.target.value)}
                    className="w-full bg-[#111724] border border-slate-800 focus:border-rose-500 rounded px-3 py-1.5 text-xs text-slate-100 outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isAdminActionPending || adminOverview?.config.freeLaunchKeyInvalidated}
                    onClick={() => void handleInvalidateFreeLaunch()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white rounded"
                  >
                    <Ban className="w-3.5 h-3.5" />
                    Invalidate Free Launch Key Now
                  </button>
                  <button
                    type="button"
                    disabled={isLoadingAdmin}
                    onClick={() => void loadAdminOverview()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isLoadingAdmin ? 'animate-spin' : ''}`} />
                    Reload Registry
                  </button>
                </div>
              </div>

              <div className="bg-[#0B0F17] border border-slate-800 rounded-md p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="block text-xs font-semibold text-white">
                    Launch Key, Multi-Period Pricing ({currencyInput}) & Manual Key Issuance
                  </span>
                  <select
                    value={currencyInput}
                    onChange={(e) => {
                      const nextCur = e.target.value === 'USD' ? 'USD' : 'KES';
                      setCurrencyInput(nextCur);
                      if (
                        nextCur === 'KES' &&
                        weeklyKesInput === '2' &&
                        monthlyKesInput === '4' &&
                        yearlyKesInput === '38'
                      ) {
                        setWeeklyKesInput('150');
                        setMonthlyKesInput('500');
                        setYearlyKesInput('5000');
                      } else if (
                        nextCur === 'USD' &&
                        weeklyKesInput === '150' &&
                        monthlyKesInput === '500' &&
                        yearlyKesInput === '5000'
                      ) {
                        setWeeklyKesInput('2');
                        setMonthlyKesInput('4');
                        setYearlyKesInput('38');
                      }
                    }}
                    className="bg-[#111724] border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-slate-100 outline-none"
                  >
                    <option value="KES">KES (Kenya Shillings)</option>
                    <option value="USD">USD (Auto-converts to KES if merchant requires KES)</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="col-span-2 sm:col-span-1">
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Free Launch Key
                    </label>
                    <input
                      type="text"
                      value={rotateKeyInput}
                      onChange={(e) => setRotateKeyInput(e.target.value.toUpperCase())}
                      className="w-full bg-[#111724] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      1 Week ({currencyInput})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={weeklyKesInput}
                      onChange={(e) => setWeeklyKesInput(e.target.value)}
                      className="w-full bg-[#111724] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      1 Month ({currencyInput})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={monthlyKesInput}
                      onChange={(e) => setMonthlyKesInput(e.target.value)}
                      className="w-full bg-[#111724] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      1 Year ({currencyInput})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={yearlyKesInput}
                      onChange={(e) => setYearlyKesInput(e.target.value)}
                      className="w-full bg-[#111724] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isAdminActionPending}
                    onClick={() => void handleReactivateFreeLaunch()}
                    className="px-3 py-1.5 text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 rounded"
                  >
                    Save Pricing / Free Key
                  </button>
                  <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[260px]">
                    <select
                      value={manualMintTier}
                      onChange={(e) => setManualMintTier(e.target.value as PaidLicenseTier)}
                      className="bg-[#111724] border border-slate-800 rounded px-2 py-1.5 text-xs text-slate-100 outline-none"
                    >
                      <option value="weekly">1 Week</option>
                      <option value="monthly">1 Month</option>
                      <option value="yearly">1 Year</option>
                    </select>
                    <input
                      type="text"
                      value={manualBindMachineId}
                      onChange={(e) => setManualBindMachineId(e.target.value)}
                      placeholder="Optional Machine ID..."
                      className="flex-1 min-w-[120px] bg-[#111724] border border-slate-800 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100 outline-none"
                    />
                    <button
                      type="button"
                      disabled={isAdminActionPending}
                      onClick={() => void handleIssueManualKey()}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white rounded shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Mint Key
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Installed Machines Table */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-200">
                  Tracked Machine Installations ({adminOverview?.machines.length ?? 0})
                </h3>
                <input
                  type="text"
                  value={machineFilter}
                  onChange={(e) => setMachineFilter(e.target.value)}
                  placeholder="Filter by Machine ID, hostname, or key..."
                  className="bg-[#0B0F17] border border-slate-800 focus:border-blue-500 rounded px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 outline-none w-64"
                />
              </div>

              <div className="overflow-x-auto border border-slate-800 rounded-md">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 px-3 font-medium">Machine ID</th>
                      <th className="py-2 px-3 font-medium">Device / OS</th>
                      <th className="py-2 px-3 font-medium">License Key & Period</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">Expires / Last Seen</th>
                      <th className="py-2 px-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 bg-[#0D131F]">
                    {filteredMachines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 text-center text-slate-400">
                          No tracked machines match your filter yet.
                        </td>
                      </tr>
                    ) : (
                      filteredMachines.map((m) => {
                        const isRevoked = m.status === 'revoked';
                        return (
                          <tr key={m.machineId} className="hover:bg-slate-800/30">
                            <td className="py-2 px-3 font-mono text-slate-100">{m.machineId}</td>
                            <td className="py-2 px-3 text-slate-300">
                              <div>{m.machineLabel}</div>
                              <div className="text-[11px] font-mono text-slate-500">{m.platform}</div>
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-200">
                              <div>{m.activeLicenseKey || '—'}</div>
                              <div className="text-[11px] text-slate-500">
                                {m.planType === 'paystack_single'
                                  ? `Paystack · ${formatTierName(m.licenseTier)}`
                                  : m.planType === 'free_launch'
                                    ? 'Free Launch'
                                    : 'No Key'}
                              </div>
                            </td>
                            <td className="py-2 px-3">
                              <span
                                className={`inline-block px-2 py-0.5 rounded font-mono text-[11px] border ${
                                  m.status === 'active'
                                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                                    : m.status === 'expired' || m.status === 'invalidated_key'
                                      ? 'bg-amber-950/60 border-amber-500/40 text-amber-200'
                                      : m.status === 'revoked'
                                        ? 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                                        : 'bg-slate-900 border-slate-700 text-slate-300'
                                }`}
                              >
                                {m.status}
                              </span>
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-400">
                              <div>
                                {m.expiresAtIso
                                  ? `Exp: ${new Date(m.expiresAtIso).toLocaleDateString()}`
                                  : 'No expiry'}
                              </div>
                              <div className="text-slate-500">
                                Seen: {new Date(m.lastSeenAtIso).toLocaleDateString()}
                              </div>
                            </td>
                            <td className="py-2 px-3 text-right">
                              <button
                                type="button"
                                disabled={isAdminActionPending}
                                onClick={() => void handleToggleMachineRevoke(m.machineId, isRevoked)}
                                className="px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded"
                              >
                                {isRevoked ? 'Reinstate' : 'Revoke'}
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Issued Single-Machine Paystack Keys Table */}
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-slate-200">
                Issued License Keys & Single-Machine Locks ({adminOverview?.licenses.length ?? 0})
              </h3>
              <div className="overflow-x-auto border border-slate-800 rounded-md">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0B0F17] text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-2 px-3 font-medium">License Key</th>
                      <th className="py-2 px-3 font-medium">Period / Plan</th>
                      <th className="py-2 px-3 font-medium">Locked Machine</th>
                      <th className="py-2 px-3 font-medium">Customer / Paystack Ref</th>
                      <th className="py-2 px-3 font-medium">Status & Expiry</th>
                      <th className="py-2 px-3 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 bg-[#0D131F]">
                    {(adminOverview?.licenses || []).map((lic) => {
                      const isInvalidated = lic.status === 'invalidated';
                      const isExpired =
                        Boolean(lic.expiresAtIso) &&
                        Date.now() > Date.parse(lic.expiresAtIso || '');
                      return (
                        <tr key={lic.licenseKey} className="hover:bg-slate-800/30">
                          <td className="py-2 px-3 font-mono text-blue-300">
                            <div className="flex items-center gap-1.5">
                              <span>{lic.licenseKey}</span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(lic.licenseKey)}
                                className="text-slate-400 hover:text-white"
                                title="Copy key"
                              >
                                <Copy className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300">
                            {lic.planType === 'paystack_single'
                              ? `${formatTierName(lic.tier)} (${lic.durationDays || 30}d · ${currency} ${lic.amountKes})`
                              : 'Free Launch (Multi)'}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-200">
                            {lic.boundMachineId ||
                              (lic.planType === 'paystack_single'
                                ? 'Unbound (locks on 1st use)'
                                : 'All until invalidated')}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-300">
                            {lic.paystackReference
                              ? `${lic.paystackReference}${
                                  lic.customerEmailMasked ? ` · ${lic.customerEmailMasked}` : ''
                                }`
                              : '—'}
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex flex-col gap-0.5">
                              <span
                                className={`inline-block w-fit px-2 py-0.5 rounded font-mono text-[11px] border ${
                                  lic.status === 'active' && !isExpired
                                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                                    : isExpired
                                      ? 'bg-amber-950/60 border-amber-500/40 text-amber-200'
                                      : 'bg-rose-950/60 border-rose-500/40 text-rose-200'
                                }`}
                              >
                                {isExpired && lic.status === 'active' ? 'expired' : lic.status}
                              </span>
                              {lic.expiresAtIso && (
                                <span className="font-mono text-[10px] text-slate-400">
                                  Until {new Date(lic.expiresAtIso).toLocaleDateString()}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              disabled={isAdminActionPending}
                              onClick={() => void handleToggleLicenseKeyStatus(lic.licenseKey, isInvalidated)}
                              className="px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded"
                            >
                              {isInvalidated ? 'Re-Activate' : 'Invalidate'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
