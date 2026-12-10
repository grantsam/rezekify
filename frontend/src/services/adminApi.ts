/**
 * Typed REST client wrappers for Admin API (/api/v1/admin/*).
 */

import { apiFetch } from './apiClient';
import type {
  AdminActionResponse,
  AdminOverviewResponse,
  AdminUserItemResponse,
  AdminUserQuotaUpdateRequest,
  AdminUsersListResponse,
  PlatformAIConfigResponse,
  PlatformAIConfigUpdateRequest,
  SharedKeyCreateRequest,
  SharedKeyResponse,
  SharedKeyUpdateRequest,
  SharedModelBatchCreateResponse,
  SharedModelCreateRequest,
  SharedModelResponse,
  SharedModelUpdateRequest,
  SharedProviderCreateRequest,
  SharedProviderDiscoverResponse,
  SharedProviderResponse,
  SharedProviderTestRequest,
  SharedProviderTestResponse,
  SharedProviderUpdateRequest,
} from '../types/api';

export async function getAdminOverview(): Promise<AdminOverviewResponse> {
  return apiFetch<AdminOverviewResponse>('/admin/overview');
}

export async function listSharedProviders(): Promise<SharedProviderResponse[]> {
  return apiFetch<SharedProviderResponse[]>('/admin/providers');
}

export async function createSharedProvider(
  payload: SharedProviderCreateRequest
): Promise<SharedProviderResponse> {
  return apiFetch<SharedProviderResponse>('/admin/providers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateSharedProvider(
  id: string,
  payload: SharedProviderUpdateRequest
): Promise<SharedProviderResponse> {
  return apiFetch<SharedProviderResponse>(`/admin/providers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteSharedProvider(id: string): Promise<AdminActionResponse> {
  return apiFetch<AdminActionResponse>(`/admin/providers/${id}`, {
    method: 'DELETE',
  });
}

export async function addSharedKey(
  providerId: string,
  payload: SharedKeyCreateRequest
): Promise<SharedKeyResponse> {
  return apiFetch<SharedKeyResponse>(`/admin/providers/${providerId}/keys`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateSharedKey(
  keyId: string,
  payload: SharedKeyUpdateRequest
): Promise<SharedKeyResponse> {
  return apiFetch<SharedKeyResponse>(`/admin/keys/${keyId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteSharedKey(keyId: string): Promise<AdminActionResponse> {
  return apiFetch<AdminActionResponse>(`/admin/keys/${keyId}`, {
    method: 'DELETE',
  });
}

export async function addSharedModel(
  providerId: string,
  payload: SharedModelCreateRequest
): Promise<SharedModelResponse> {
  return apiFetch<SharedModelResponse>(`/admin/providers/${providerId}/models`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateSharedModel(
  modelId: string,
  payload: SharedModelUpdateRequest
): Promise<SharedModelResponse> {
  return apiFetch<SharedModelResponse>(`/admin/models/${modelId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function deleteSharedModel(modelId: string): Promise<AdminActionResponse> {
  return apiFetch<AdminActionResponse>(`/admin/models/${modelId}`, {
    method: 'DELETE',
  });
}

export async function testSharedProvider(
  providerId: string,
  payload: SharedProviderTestRequest = {}
): Promise<SharedProviderTestResponse> {
  return apiFetch<SharedProviderTestResponse>(`/admin/providers/${providerId}/test`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function discoverProviderModels(
  providerId: string,
  keyId?: string | null
): Promise<SharedProviderDiscoverResponse> {
  return apiFetch<SharedProviderDiscoverResponse>(`/admin/providers/${providerId}/discover-models`, {
    method: 'POST',
    body: JSON.stringify(keyId ? { key_id: keyId } : {}),
  });
}

export async function batchAddSharedModels(
  providerId: string,
  models: SharedModelCreateRequest[]
): Promise<SharedModelBatchCreateResponse> {
  return apiFetch<SharedModelBatchCreateResponse>(`/admin/providers/${providerId}/models/batch`, {
    method: 'POST',
    body: JSON.stringify({ models }),
  });
}

export async function getPlatformConfig(): Promise<PlatformAIConfigResponse> {
  return apiFetch<PlatformAIConfigResponse>('/admin/config');
}

export async function updatePlatformConfig(
  payload: PlatformAIConfigUpdateRequest
): Promise<PlatformAIConfigResponse> {
  return apiFetch<PlatformAIConfigResponse>('/admin/config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function listAdminUsers(search?: string): Promise<AdminUsersListResponse> {
  const trimmed = search?.trim();
  const qs = trimmed ? `?search=${encodeURIComponent(trimmed)}` : '';
  return apiFetch<AdminUsersListResponse>(`/admin/users${qs}`);
}

export async function updateAdminUserQuota(
  userId: string,
  payload: AdminUserQuotaUpdateRequest
): Promise<AdminUserItemResponse> {
  return apiFetch<AdminUserItemResponse>(`/admin/users/${userId}/quota`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
