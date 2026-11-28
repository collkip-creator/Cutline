import type {
  AspectRatio,
  ClipCandidate,
  EncodeMode,
  ExportQuality,
  ExportResult,
  ProjectRecord,
} from '../types';

/**
 * Resolves API and media URLs cleanly across both runtimes:
 * - Web / Express server (default): relative path ('')
 * - Tauri v2 Desktop WebView: routes local media/FFmpeg calls to 127.0.0.1:43111
 *   and social OAuth / publishing calls to the hosted Express cloud backend.
 */
export const isTauriRuntime =
  typeof window !== 'undefined' &&
  Boolean((window as unknown as Record<string, unknown>).__TAURI_INTERNALS__);

export const API_BASE_URL: string =
  import.meta.env.VITE_SIDECAR_URL || (isTauriRuntime ? 'http://127.0.0.1:43111' : '');

export const DEFAULT_DEV_APP_URL =
  'https://ais-dev-qvfa2liarlhd3elkox55tu-415526218247.europe-west2.run.app';
export const DEFAULT_SHARED_APP_URL =
  'https://ais-pre-qvfa2liarlhd3elkox55tu-415526218247.europe-west2.run.app';

const CLOUD_URL_STORAGE_KEY = 'cutline_cloud_app_url';

export function getCloudAppUrl(): string {
  if (!isTauriRuntime && typeof window !== 'undefined') {
    return window.location.origin;
  }
  try {
    const saved = localStorage.getItem(CLOUD_URL_STORAGE_KEY)?.trim().replace(/\/+$/, '');
    if (saved && /^https?:\/\//i.test(saved)) return saved;
  } catch {
    // ignore storage access issues
  }
  const envUrl = String(import.meta.env.VITE_CLOUD_APP_URL || '').trim().replace(/\/+$/, '');
  return envUrl || DEFAULT_SHARED_APP_URL;
}

export function setCloudAppUrl(url: string): string {
  const cleaned = url.trim().replace(/\/+$/, '');
  try {
    if (cleaned) {
      localStorage.setItem(CLOUD_URL_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(CLOUD_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return getCloudAppUrl();
}

export interface SidecarDiagnostics {
  running: boolean;
  port_listening?: boolean;
  spawn_error: string | null;
  terminated: string | null;
  logs: string[];
  log_file_path: string;
  log_file_tail: string;
}

export function apiUrl(path: string): string {
  if (!path.startsWith('/')) return `${API_BASE_URL}/${path}`;
  return `${API_BASE_URL}${path}`;
}

export function socialApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return isTauriRuntime ? `${getCloudAppUrl()}${normalized}` : normalized;
}

export async function socialApiFetch(path: string, init?: RequestInit): Promise<Response> {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const currentBase = isTauriRuntime ? getCloudAppUrl() : '';
  const target = isTauriRuntime ? `${currentBase}${normalized}` : normalized;
  const headers = new Headers(init?.headers || undefined);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  const machineId = getOrCreateMachineIdHeaderSync();
  if (machineId && !headers.has('X-Cutline-Machine-Id')) {
    headers.set('X-Cutline-Machine-Id', machineId);
  }
  const requestInit: RequestInit = {
    ...init,
    headers,
    credentials: init?.credentials ?? (isTauriRuntime ? 'omit' : 'same-origin'),
  };

  try {
    const res = await fetch(target, requestInit);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // If Tauri hit private ais-dev URL and got redirected to an HTML sign-in gate, retry public Shared URL
    if (
      isTauriRuntime &&
      currentBase !== DEFAULT_SHARED_APP_URL &&
      ct.includes('text/html') &&
      normalized.startsWith('/api/')
    ) {
      try {
        const fallbackRes = await fetch(`${DEFAULT_SHARED_APP_URL}${normalized}`, requestInit);
        if (!(fallbackRes.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
          setCloudAppUrl(DEFAULT_SHARED_APP_URL);
          return fallbackRes;
        }
      } catch {
        // Fall through to return original response
      }
    }
    return res;
  } catch (err) {
    // If Tauri was pointed at private ais-dev URL (which fails CORS on auth proxy), auto-retry public Shared URL
    if (isTauriRuntime && currentBase !== DEFAULT_SHARED_APP_URL) {
      try {
        const fallbackRes = await fetch(`${DEFAULT_SHARED_APP_URL}${normalized}`, requestInit);
        setCloudAppUrl(DEFAULT_SHARED_APP_URL);
        return fallbackRes;
      } catch {
        // Fall through to report clear error
      }
    }
    const msg = err instanceof Error ? err.message : String(err || 'Network error');
    if (isTauriRuntime) {
      throw new Error(
        `Could not reach Cutline Cloud backend (${currentBase}): ${msg}. Check your internet connection or switch to the Public Shared URL in License & Machine / Social Accounts settings.`
      );
    }
    throw new Error(`Request to ${path} failed (${msg}).`);
  }
}

export async function openExternalBrowserUrl(url: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (isTauriRuntime) {
    const internals = (window as unknown as Record<string, any>).__TAURI_INTERNALS__;
    if (internals?.invoke) {
      try {
        await internals.invoke('open_external_url', { url });
        return true;
      } catch {
        try {
          await internals.invoke('plugin:shell|open', { path: url });
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }
  const win = window.open(url, '_blank', 'noopener,noreferrer');
  return Boolean(win);
}

export async function getTauriSidecarDiagnostics(): Promise<SidecarDiagnostics | null> {
  if (!isTauriRuntime) return null;
  const internals = (window as unknown as Record<string, any>).__TAURI_INTERNALS__;
  if (!internals?.invoke) return null;
  try {
    return (await internals.invoke('get_sidecar_diagnostics')) as SidecarDiagnostics;
  } catch {
    return null;
  }
}

export async function restartTauriSidecar(): Promise<void> {
  if (!isTauriRuntime) return;
  const internals = (window as unknown as Record<string, any>).__TAURI_INTERNALS__;
  if (internals?.invoke) {
    await internals.invoke('restart_sidecar');
  }
}

export async function checkSidecarHealth(timeoutMs = 2500): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl('/api/health'), { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function getOrCreateMachineIdHeaderSync(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    let machineId = localStorage.getItem('cutline_machine_id')?.trim() || '';
    if (!machineId && !isTauriRuntime) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.toUpperCase();
      machineId = `WEB-${rand}`;
      localStorage.setItem('cutline_machine_id', machineId);
    }
    return machineId;
  } catch {
    return '';
  }
}

export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = apiUrl(path);
  const method = (init?.method || 'GET').toUpperCase();
  const headers = new Headers(init?.headers || undefined);
  const machineId = getOrCreateMachineIdHeaderSync();
  if (machineId && !headers.has('X-Cutline-Machine-Id')) {
    headers.set('X-Cutline-Machine-Id', machineId);
  }
  const requestInit: RequestInit = { ...init, headers };
  // Never blindly retry large POST uploads/mutations many times; retry idempotent GETs briefly.
  const maxAttempts = isTauriRuntime && method === 'GET' ? 4 : 1;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fetch(url, requestInit);
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 600));
      }
    }
  }

  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'Network error');
  if (isTauriRuntime) {
    const diag = await getTauriSidecarDiagnostics();
    const detail = diag?.spawn_error || diag?.terminated;
    if (detail) {
      throw new Error(
        `Local sidecar stopped (${detail}). Log: ${diag?.log_file_path || '%USERPROFILE%\\.cutline_studio\\sidecar.log'}`
      );
    }
    if (diag && diag.running && !diag.port_listening) {
      throw new Error(
        `Local sidecar is still starting (port 43111 not open yet). Wait a few seconds or check ${diag.log_file_path}.`
      );
    }
    throw new Error(
      `Local sidecar unreachable (${msg}). Check %USERPROFILE%\\.cutline_studio\\sidecar.log if cutline-sidecar failed to start on 127.0.0.1:43111.`
    );
  }
  throw new Error(
    `Request to ${path} failed (${msg}). If uploading a large file over the web preview, try a shorter MP4 (<25 MB) or run the desktop Tauri app locally.`
  );
}

export async function readJsonResponse<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const trimmed = text.trim();
      const looksLikeHtml =
        contentType.includes('text/html') ||
        trimmed.startsWith('<!DOCTYPE') ||
        trimmed.startsWith('<!doctype') ||
        trimmed.startsWith('<html');

      if (!res.ok) {
        const cleanSnippet = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 180);
        throw new Error(`HTTP ${res.status}: ${cleanSnippet || 'Request failed'}`);
      }

      if (looksLikeHtml) {
        if (
          res.redirected ||
          /accounts\.google\.com|Sign in|Google Workspace|AI Studio/i.test(trimmed)
        ) {
          throw new Error(
            `Gateway returned an HTML sign-in page (HTTP ${res.status}) instead of JSON. Reload the web preview or update your Cloud App URL in Desktop settings.`
          );
        }
        if (/id=["']root["']|Cutline Studio/i.test(trimmed)) {
          throw new Error(
            `API endpoint returned the web app HTML shell (HTTP ${res.status}) instead of JSON. Ensure you are running the full-stack server (not a static frontend preview).`
          );
        }
      }

      const preview = trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 140);
      throw new Error(
        `Unexpected non-JSON response (HTTP ${res.status}${contentType ? `, ${contentType.split(';')[0]}` : ''}): ${preview}`
      );
    }
  }
  if (!res.ok) {
    throw new Error(parsed?.error || parsed?.detail || `HTTP ${res.status} error`);
  }
  return parsed as T;
}

export interface ExportClipParams {
  project: ProjectRecord;
  clip: ClipCandidate;
  aspectRatio: AspectRatio;
  encodeMode: EncodeMode;
  exportQuality?: ExportQuality;
  includeSrt?: boolean;
  burnCaptions?: boolean;
  onProjectRecovered?: (recovered: ProjectRecord) => void;
}

export async function exportClipWithRecovery({
  project,
  clip,
  aspectRatio,
  encodeMode,
  exportQuality = '1080p',
  includeSrt = true,
  burnCaptions = true,
  onProjectRecovered,
}: ExportClipParams): Promise<ExportResult> {
  const effectiveIncludeSrt = clip.subtitles?.enabled === false ? false : includeSrt;
  const effectiveBurnCaptions = clip.subtitles?.enabled === false ? false : burnCaptions;

  const sendExport = (targetProject: ProjectRecord) =>
    apiFetch('/api/clips/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        video_hash: targetProject.video_hash,
        filename: targetProject.filename,
        local_path: targetProject.local_path,
        video_url: targetProject.video_url,
        clip,
        subtitle_config: clip.subtitles || null,
        aspect_ratio: aspectRatio,
        encode_mode: encodeMode,
        export_quality: exportQuality,
        include_srt: effectiveIncludeSrt,
        burn_captions: effectiveBurnCaptions,
      }),
    });

  let activeTarget = project;
  let res = await sendExport(activeTarget);

  if (res.status === 404) {
    let recovered: ProjectRecord | null = null;
    try {
      const listRes = await apiFetch('/api/projects');
      if (listRes.ok) {
        const projects = await readJsonResponse<ProjectRecord[]>(listRes);
        recovered =
          projects.find((p) => p.video_hash === project.video_hash) ||
          projects.find((p) => p.filename === project.filename) ||
          projects.find((p) => p.title === project.title) ||
          null;
      }
    } catch {
      // ignore list recovery lookup failure
    }

    if (
      !recovered &&
      (project.filename === 'cutline_architecture_briefing.mp4' ||
        project.video_url?.includes('cutline_architecture_briefing.mp4'))
    ) {
      try {
        const sampleRes = await apiFetch('/api/projects/sample', { method: 'POST' });
        if (sampleRes.ok) {
          const sampleData = await readJsonResponse<{ project: ProjectRecord }>(sampleRes);
          recovered = sampleData.project;
        }
      } catch {
        // ignore sample re-synthesis failure
      }
    }

    if (recovered) {
      activeTarget = recovered;
      onProjectRecovered?.(recovered);
      res = await sendExport(recovered);
    }
  }

  const data = await readJsonResponse<ExportResult & { resolved_video_hash?: string }>(res);

  if (data.resolved_video_hash && data.resolved_video_hash !== activeTarget.video_hash) {
    try {
      const listRes = await apiFetch('/api/projects');
      if (listRes.ok) {
        const projects = await readJsonResponse<ProjectRecord[]>(listRes);
        const synced = projects.find((p) => p.video_hash === data.resolved_video_hash);
        if (synced) {
          onProjectRecovered?.(synced);
        }
      }
    } catch {
      // ignore non-fatal sync
    }
  }

  return data;
}

export interface IngestProgressEvent {
  type: 'progress' | 'result' | 'error';
  stage?: string;
  message?: string;
  mp3_ready?: boolean;
  segment_count?: number;
  error?: string;
}

export async function readIngestStreamResponse<T = any>(
  res: Response,
  onProgress?: (event: IngestProgressEvent) => void
): Promise<T> {
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.ok && !ctype.includes('application/x-ndjson')) {
    return readJsonResponse<T>(res);
  }
  if (!ctype.includes('application/x-ndjson') || !res.body) {
    return readJsonResponse<T>(res);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: T | null = null;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const evt = JSON.parse(trimmed) as IngestProgressEvent & T;
    if (evt.type === 'progress') {
      onProgress?.(evt);
    } else if (evt.type === 'error') {
      throw new Error(evt.error || 'Media ingest pipeline failed.');
    } else if (evt.type === 'result') {
      finalResult = evt as T;
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      processLine(line);
      nl = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    processLine(buffer);
  }

  if (finalResult === null) {
    throw new Error('Stream closed before ingest pipeline completed.');
  }
  return finalResult;
}
