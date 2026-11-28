export type AspectRatio = '16:9' | '9:16';
export type EncodeMode = 'stream_copy' | 'reencode';
export type ExportQuality = '360p' | '720p' | '1080p';
export type PublishPlatform = 'youtube_shorts' | 'tiktok' | 'instagram_reels' | 'x_video';
export type PublishStatus = 'queued' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';

export interface WordTimestamp {
  word: string;
  start_sec: number;
  end_sec: number;
  confidence: number;
}

export interface TranscriptSegment {
  id: number;
  start_sec: number;
  end_sec: number;
  text: string;
  words: WordTimestamp[];
}

export interface Transcript {
  video_hash: string;
  source_path: string;
  language: string;
  duration_sec: number;
  model_name: string;
  created_at_iso: string;
  segments: TranscriptSegment[];
}

export type ClipCategory = 'lesson' | 'entertainment' | 'insight' | 'hook';
export type VideoCategory =
  | 'business'
  | 'comedy'
  | 'motivation'
  | 'politics'
  | 'sports'
  | 'relationships'
  | 'technology'
  | 'education'
  | 'gaming'
  | 'general';
export type VideoCategoryOption = 'auto' | VideoCategory;
export type GamingClipType =
  | 'gameplay_highlight'
  | 'commentary_highlight'
  | 'synced_gameplay_reaction';
export type ClipSentiment = 'Positive' | 'Negative' | 'Neutral';
export type SubtitlePreset = 'classic' | 'bold_box' | 'yellow_pop' | 'minimal';
export type SubtitlePosition = 'bottom' | 'middle' | 'top';

export interface SubtitleCue {
  id: string;
  start_sec: number;
  end_sec: number;
  text: string;
}

export interface SubtitleConfig {
  enabled: boolean;
  preset: SubtitlePreset;
  position: SubtitlePosition;
  font_size: number;
  show_hook_banner: boolean;
  custom_cues?: SubtitleCue[];
}

export type FocusMode = 'smart_auto' | 'center' | 'manual';

export interface FocusKeyframe {
  time_sec: number;
  x_norm: number;
  y_norm: number;
  confidence: number;
  label?: string;
}

export interface FocusConfig {
  mode: FocusMode;
  target_x: number;
  smoothing: number;
  keyframes: FocusKeyframe[];
  source?: string;
}

export interface ClipCandidate {
  id: string;
  title: string;
  category?: ClipCategory;
  video_category?: VideoCategory;
  viral_triggers?: string[];
  gaming_clip_type?: GamingClipType;
  sentiment?: ClipSentiment;
  start_sec: number;
  end_sec: number;
  hook_score: number;
  lesson_score?: number;
  entertainment_score?: number;
  reason: string;
  caption_hook: string;
  tags: string[];
  snapped_to_words?: boolean;
  subtitles?: SubtitleConfig;
  focus?: FocusConfig;
}

export interface ProjectRecord {
  video_hash: string;
  title: string;
  filename: string;
  local_path: string;
  audio_path?: string | null;
  audio_url?: string | null;
  video_url: string;
  source_url: string | null;
  video_category?: VideoCategory | null;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  has_audio: boolean;
  created_at_iso: string;
  clips: ClipCandidate[];
  transcript_cached?: boolean;
}

export interface ExportResult {
  clip_id: string;
  video_path: string;
  srt_path: string | null;
  ass_path: string | null;
  video_url: string;
  srt_url: string | null;
  ass_url: string | null;
  aspect_ratio: AspectRatio;
  encode_mode: EncodeMode;
  export_quality?: ExportQuality;
  duration_sec: number;
  file_size_bytes: number;
}

export interface PublishJob {
  job_id: string;
  clip_id: string;
  clip_title: string;
  video_path: string;
  srt_path: string | null;
  platform: PublishPlatform;
  caption_text: string;
  tags: string[];
  status: PublishStatus;
  scheduled_at_iso: string | null;
  created_at_iso: string;
  updated_at_iso: string;
  published_url: string | null;
  error_message: string | null;
  attempts: number;
}

export interface PublishChannelConfig {
  platform: PublishPlatform;
  enabled: boolean;
  endpoint_url: string;
  has_token: boolean;
  token_preview: string;
  payload_mode: 'multipart' | 'json';
  default_hashtags: string[];
  updated_at_iso: string | null;
}

export interface ArchTreeNode {
  path: string;
  layer: 'core' | 'adapter' | 'ui' | 'tests' | 'root';
  bytes: number;
}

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

export interface MachineInstallationRecord {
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

export interface LicensingSummaryStats {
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

export interface PublicLicenseStatusResponse {
  licensed: boolean;
  reason: string;
  machine: MachineInstallationRecord;
  entitlements?: MachineEntitlements;
  summary: LicensingSummaryStats;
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

export interface PaystackCheckoutOrder {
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
  status: 'pending' | 'paid' | 'failed';
  resultDesc: string;
  paystackTransactionId: string | null;
  issuedLicenseKey: string | null;
  isSandbox: boolean;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface IssuedLicenseRecord {
  licenseKey: string;
  planType: LicensePlanType;
  tier: LicenseTier;
  durationDays: number | null;
  expiresAtIso: string | null;
  status: 'active' | 'invalidated';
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

export interface AdminLicensingOverview {
  config: {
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
  };
  plans: LicensePlanOption[];
  summary: LicensingSummaryStats;
  machines: MachineInstallationRecord[];
  licenses: IssuedLicenseRecord[];
  paystackOrders: PaystackCheckoutOrder[];
  paystackConfigured: boolean;
}

