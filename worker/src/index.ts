import { getSession } from './dbHelpers.ts';
import { jsonResponse, parseAllowedOrigins, securityHeaders } from './http.ts';
import { resolveWorkerLimits } from './limits.ts';
import { handleAdminRoutes } from './routes/admin.ts';
import { handleAiRoutes, UpstreamGeminiError } from './routes/ai.ts';
import { handleAuthMeRoute, handlePublicRoutes } from './routes/auth.ts';
import { handleCommonWordRoutes } from './routes/commonWords.ts';
import { handleWordRoutes } from './routes/words.ts';
import type { AuthedRequestContext, Env, RequestContext } from './types.ts';

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    const origin = request.headers.get('Origin');

    if (origin && !allowedOrigins.has(origin)) {
      return jsonResponse({ error: 'Origin not permitted.' }, 403, null, allowedOrigins);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: securityHeaders(origin, allowedOrigins) });
    }

    const sessionSecret = (env.SESSION_SECRET ?? '').trim();
    const adminUsername = (env.ADMIN_USERNAME ?? 'admin').trim();
    const adminPin = (env.ADMIN_PIN ?? '').trim();
    const inviteCode = (env.FAMILY_INVITE_CODE ?? '').trim();

    if (sessionSecret.length < 16) {
      return jsonResponse(
        { error: 'Server misconfigured: SESSION_SECRET secret must be set (>= 16 chars).' },
        503,
        origin,
        allowedOrigins
      );
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const ctx: RequestContext = {
      request,
      env,
      url,
      pathname,
      origin,
      allowedOrigins,
      limits: resolveWorkerLimits(env),
      sessionSecret,
      adminUsername,
      adminPin,
      inviteCode,
    };

    try {
      const publicResponse = await handlePublicRoutes(ctx);
      if (publicResponse) return publicResponse;

      const session = await getSession(request, env, sessionSecret);
      if (!session) {
        return jsonResponse({ error: 'Please sign in to continue.' }, 401, origin, allowedOrigins);
      }

      const authedCtx: AuthedRequestContext = { ...ctx, session };
      const response =
        handleAuthMeRoute(authedCtx) ??
        (await handleCommonWordRoutes(authedCtx)) ??
        (await handleAdminRoutes(authedCtx)) ??
        (await handleWordRoutes(authedCtx)) ??
        (await handleAiRoutes(authedCtx));

      return response ?? jsonResponse({ error: 'Not found.' }, 404, origin, allowedOrigins);
    } catch (err) {
      if (err instanceof UpstreamGeminiError) {
        if (err.upstreamStatus === 402) {
          return jsonResponse(
            {
              error:
                'Gemini returned 402 (Payment Required). Check that GEMINI_API_KEY belongs to a Google AI Studio project with active prepaid credits/billing.',
            },
            402,
            origin,
            allowedOrigins
          );
        }
        if (err.upstreamStatus === 401 || err.upstreamStatus === 403) {
          return jsonResponse(
            { error: 'Gemini rejected the API key. Check the GEMINI_API_KEY secret.' },
            502,
            origin,
            allowedOrigins
          );
        }
        if (err.upstreamStatus === 429) {
          return jsonResponse(
            { error: 'Gemini upstream rate limit reached. Please wait a moment and try again.' },
            429,
            origin,
            allowedOrigins
          );
        }
      }
      return jsonResponse({ error: 'Internal server error.' }, 500, origin, allowedOrigins);
    }
  },
};
