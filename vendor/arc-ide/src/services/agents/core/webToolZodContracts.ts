import { z } from 'zod';

const webArgs = {
  query: z.string().trim().min(1).max(2000).optional(),
  url: z.string().trim().min(1).max(4096).optional(),
  maxResults: z.number().int().min(1).max(10).optional(),
  max_results: z.number().int().min(1).max(10).optional(),
  maxLength: z.number().int().min(100).max(50000).optional(),
  max_length: z.number().int().min(100).max(50000).optional(),
};

const manageWeb = z.object({
  ...webArgs,
  action: z.enum(['search', 'fetch', 'fetch_url', 'read_url', 'download_pdf']).default('search'),
  savePath: z.string().optional(),
}).passthrough().superRefine((value, ctx) => {
  if (value.action === 'search' ? !value.query : !value.url) {
    const field = value.action === 'search' ? 'query' : 'url';
    ctx.addIssue({ code: 'custom', path: [field], message: `${field} is required for ${value.action}` });
  }
});

const knowledgeWeb = z.object({ ...webArgs, action: z.enum(['search', 'read_url']).default('search') })
  .passthrough().superRefine((value, ctx) => {
    // Preserve legacy read_url calls that supply the URL in query.
    if (value.action === 'search' ? !value.query : !(value.url || value.query)) {
      const field = value.action === 'search' ? 'query' : 'url';
      ctx.addIssue({ code: 'custom', path: [field], message: `${field} is required for ${value.action}` });
    }
  });

export const WEB_ZOD_CONTRACTS: Record<string, z.ZodTypeAny> = {
  web_search: z.object({ ...webArgs, query: z.string().trim().min(1).max(2000) }).passthrough(),
  web_fetch: z.object({ ...webArgs, url: z.string().trim().min(1).max(4096) }).passthrough(),
  manage_web: manageWeb,
  knowledge_web_search: knowledgeWeb,
  google_search: z.object({ ...webArgs, query: z.string().trim().min(1).max(2000) }).passthrough(),
  googleSearch: z.object({ ...webArgs, query: z.string().trim().min(1).max(2000) }).passthrough(),
  read_web_page: z.object({ ...webArgs, url: z.string().trim().min(1).max(4096) }).passthrough(),
  fetch_web_page: z.object({ ...webArgs, url: z.string().trim().min(1).max(4096) }).passthrough(),
  deep_web_search: z.object({ ...webArgs, query: z.string().trim().min(1).max(6000), mode: z.enum(['general', 'circuit_design', 'circuit']).optional() }).passthrough(),
};
