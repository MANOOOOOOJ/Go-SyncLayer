import type { TemplateDetailDTO } from '@synclayer/shared';
import { apiGet } from './api';

export async function fetchTemplates(signal?: AbortSignal): Promise<TemplateDetailDTO[]> {
  const data = await apiGet<{ templates: TemplateDetailDTO[] }>('/templates', signal, true);
  return data.templates;
}

export async function fetchTemplateByKey(
  key: string,
  signal?: AbortSignal,
): Promise<TemplateDetailDTO> {
  const data = await apiGet<{ template: TemplateDetailDTO }>(`/templates/${key}`, signal, true);
  return data.template;
}
