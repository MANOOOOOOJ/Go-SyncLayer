import { Router } from 'express';
import {
  STARTER_TEMPLATES,
  TEMPLATE_BLUEPRINTS,
  templateKeyParamSchema,
  type ApiSuccess,
  type TemplateDetailDTO,
} from '@synclayer/shared';
import { validateParams } from '../middleware/validate.js';
import { AppError } from '../utils/AppError.js';

export function createTemplateRouter(): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const templates: TemplateDetailDTO[] = STARTER_TEMPLATES.map((tpl) => {
      const blueprints = TEMPLATE_BLUEPRINTS[tpl.key] ?? [];
      return {
        ...tpl,
        objectCount: blueprints.length,
        blueprints,
      };
    });
    const body: ApiSuccess<{ templates: TemplateDetailDTO[] }> = {
      ok: true,
      data: { templates },
    };
    res.status(200).json(body);
  });

  router.get('/:key', validateParams(templateKeyParamSchema), (req, res) => {
    const key = req.params.key as string;
    const tpl = STARTER_TEMPLATES.find((t) => t.key === key);
    if (!tpl) {
      throw new AppError(404, 'TEMPLATE_NOT_FOUND', `Template not found: ${key}`);
    }
    const blueprints = TEMPLATE_BLUEPRINTS[tpl.key] ?? [];
    const body: ApiSuccess<{ template: TemplateDetailDTO }> = {
      ok: true,
      data: {
        template: {
          ...tpl,
          objectCount: blueprints.length,
          blueprints,
        },
      },
    };
    res.status(200).json(body);
  });

  return router;
}
