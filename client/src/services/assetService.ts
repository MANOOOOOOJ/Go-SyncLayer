import type { ApiResponse, WorkspaceAssetDTO } from '@synclayer/shared';
import { ApiClientError, runSingleFlightRefresh } from './api';

const API_BASE_URL = (import.meta.env.VITE_API_URL as string | undefined) || '/api';

export interface UploadAssetOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

function sendXhrUpload(
  workspaceId: string,
  file: File,
  options: UploadAssetOptions,
): Promise<{ status: number; body: ApiResponse<{ asset: WorkspaceAssetDTO }> | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const formData = new FormData();
    formData.append('file', file);

    xhr.open('POST', `${API_BASE_URL}/workspaces/${workspaceId}/assets`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');

    if (options.signal) {
      if (options.signal.aborted) {
        reject(new DOMException('Upload aborted', 'AbortError'));
        return;
      }
      options.signal.addEventListener(
        'abort',
        () => {
          xhr.abort();
        },
        { once: true },
      );
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && options.onProgress) {
        options.onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      let body: ApiResponse<{ asset: WorkspaceAssetDTO }> | null = null;
      try {
        body = JSON.parse(xhr.responseText) as ApiResponse<{ asset: WorkspaceAssetDTO }>;
      } catch {
        body = null;
      }
      resolve({ status: xhr.status, body });
    };

    xhr.onerror = () => reject(new Error('Network error while uploading image.'));
    xhr.onabort = () => reject(new DOMException('Upload aborted', 'AbortError'));
    xhr.send(formData);
  });
}

export async function uploadWorkspaceAsset(
  workspaceId: string,
  file: File,
  options: UploadAssetOptions = {},
  retried = false,
): Promise<WorkspaceAssetDTO> {
  const { status, body } = await sendXhrUpload(workspaceId, file, options);

  if (status === 401 && !retried) {
    const refreshed = await runSingleFlightRefresh();
    if (refreshed) {
      return uploadWorkspaceAsset(workspaceId, file, options, true);
    }
  }

  if (status < 200 || status >= 300 || !body || !body.ok) {
    const code = body && !body.ok ? body.error.code : 'UPLOAD_FAILED';
    const message =
      body && !body.ok ? body.error.message : `Image upload failed (${status}).`;
    throw new ApiClientError(status, code, message);
  }

  return body.data.asset;
}

export async function fetchWorkspaceAssetBlob(
  workspaceId: string,
  assetId: string,
  signal?: AbortSignal,
  retried = false,
): Promise<Blob> {
  const response = await fetch(`${API_BASE_URL}/workspaces/${workspaceId}/assets/${assetId}`, {
    method: 'GET',
    credentials: 'include',
    signal,
  });

  if (response.status === 401 && !retried) {
    const refreshed = await runSingleFlightRefresh();
    if (refreshed) {
      return fetchWorkspaceAssetBlob(workspaceId, assetId, signal, true);
    }
  }

  if (!response.ok) {
    let message = `Unable to load image (${response.status}).`;
    let code = 'ASSET_LOAD_FAILED';
    try {
      const json = (await response.json()) as ApiResponse<never>;
      if (!json.ok) {
        code = json.error.code;
        message = json.error.message;
      }
    } catch {
      // Keep default error message for non-JSON error responses.
    }
    throw new ApiClientError(response.status, code, message);
  }

  return response.blob();
}
