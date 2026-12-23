/**
 * وزنة — Admin BFF for Cloudflare Workers
 *
 * Secrets:
 *   PB_URL            = https://your-pocketbase.example.com
 *   ALLOWED_ORIGINS   = https://mohammedb1997.github.io,https://www.waznah.com
 *   COOKIE_NAME       = WZ_ADMIN_SESSION (optional)
 *   COOKIE_SAMESITE   = Strict | Lax | None (default: Strict)
 *
 * Purpose:
 *   1) Authenticate the PocketBase superuser on the server.
 *   2) Keep the PocketBase bearer token out of browser JavaScript/storage.
 *   3) Proxy only /api/* requests after checking the HttpOnly session cookie.
 *   4) Bypass ngrok browser warning when PocketBase is behind an ngrok tunnel.
 */

const DEFAULT_COOKIE = 'WZ_ADMIN_SESSION';
const NGROK_SKIP_HEADER = 'ngrok-skip-browser-warning';

function json(data, status = 200, origin = null) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  };

  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers['access-control-allow-credentials'] = 'true';
    headers['vary'] = 'Origin';
  }

  return new Response(JSON.stringify(data), {
    status,
    headers,
  });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin');

  if (!origin) return null;

  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  return allowed.includes(origin) ? origin : null;
}

function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'Content-Type,Accept,X-Requested-With',
    'access-control-max-age': '600',
    'vary': 'Origin',
  };
}

function parseCookies(cookieHeader) {
  const out = {};

  for (const part of String(cookieHeader || '').split(';')) {
    const i = part.indexOf('=');

    if (i < 0) continue;

    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }

  return out;
}

function pbBase(env) {
  return String(env.PB_URL || '').replace(/\/$/, '');
}

function safePath(pathname) {
  // Only proxy PocketBase API paths.
  // Never expose arbitrary worker URLs.
  return pathname.startsWith('/api/') || pathname === '/api'
    ? pathname
    : null;
}

// ---------------------------------------------------------------------
// قراءة عامة للموقع الرئيسي: /public/api/...
// يسمح فقط بـ GET لسجلات الكولكشنز وملفات الصور، بدون جلسة الإدارة
// (نفس ما كان الموقع يقرأه مباشرة من PocketBase)، وقواعد القراءة في
// PocketBase نفسه تبقى هي الحاكمة. هذا يعطي الموقع عنواناً ثابتاً حتى لو
// تغيّر رابط النفق — يكفي تحديث PB_URL في Worker.
// ---------------------------------------------------------------------
const PUBLIC_PREFIX = '/public';
// أسماء الكولكشنز التي تبدأ بـ _ (مثل _superusers) كولكشنز نظام، فلا تُعرض.
const PUBLIC_PATH_RE = /^\/api\/(collections\/[A-Za-z0-9][A-Za-z0-9_]*\/records|files\/[A-Za-z0-9][A-Za-z0-9_]*\/[A-Za-z0-9]+\/[^/]+)$/;

function publicCorsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,OPTIONS',
    'access-control-allow-headers': 'Accept,Content-Type,ngrok-skip-browser-warning',
    'access-control-max-age': '600',
  };
}

async function handlePublic(request, env, url) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: publicCorsHeaders() });
  }

  const path = url.pathname.slice(PUBLIC_PREFIX.length);

  if ((request.method !== 'GET' && request.method !== 'HEAD') || !PUBLIC_PATH_RE.test(path)) {
    return new Response(JSON.stringify({ message: 'Not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8', ...publicCorsHeaders() },
    });
  }

  const base = pbBase(env);
  if (!base) {
    return new Response(JSON.stringify({ message: 'PB_URL غير مضبوط في Worker.' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8', ...publicCorsHeaders() },
    });
  }

  let upstream;
  try {
    upstream = await fetch(base + path + url.search, {
      method: request.method,
      headers: { accept: request.headers.get('accept') || '*/*', [NGROK_SKIP_HEADER]: 'true' },
    });
  } catch (_) {
    return new Response(JSON.stringify({ message: 'تعذّر الاتصال بPocketBase.' }), {
      status: 502,
      headers: { 'content-type': 'application/json; charset=utf-8', ...publicCorsHeaders() },
    });
  }

  const out = new Response(upstream.body, upstream);
  // لا نمرر أي كوكيز أو ترويسات CORS من الخادم الأصلي.
  out.headers.delete('set-cookie');
  out.headers.delete('access-control-allow-credentials');
  Object.entries(publicCorsHeaders()).forEach(([k, v]) => out.headers.set(k, v));
  out.headers.set('x-content-type-options', 'nosniff');
  return out;
}

async function authenticate(request, env, origin) {
  let body;

  try {
    body = await request.json();
  } catch {
    return json(
      { message: 'طلب دخول غير صالح.' },
      400,
      origin
    );
  }

  const identity = String(body.identity || '').trim();
  const password = String(body.password || '');

  if (!identity || !password) {
    return json(
      { message: 'بيانات الدخول ناقصة.' },
      400,
      origin
    );
  }

  const base = pbBase(env);

  if (!base) {
    return json(
      { message: 'PB_URL غير مضبوط في Worker.' },
      500,
      origin
    );
  }

  const endpoints = [
    '/api/collections/_superusers/auth-with-password',
    '/api/admins/auth-with-password',
  ];

  let lastStatus = 401;

  for (const path of endpoints) {
    try {
      const res = await fetch(base + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json',

          // مهم عند استخدام PocketBase خلف ngrok
          [NGROK_SKIP_HEADER]: 'true',
        },
        body: JSON.stringify({
          identity,
          password,
        }),
      });

      if (res.ok) {
        const data = await res.json();

        const token = String(data.token || '');

        if (!token) {
          return json(
            { message: 'الخادم لم يُرجع جلسة صالحة.' },
            502,
            origin
          );
        }

        const cookieName =
          env.COOKIE_NAME || DEFAULT_COOKIE;

        const sameSite =
          String(env.COOKIE_SAMESITE || 'Strict');

        if (!['Strict', 'Lax', 'None'].includes(sameSite)) {
          return json(
            { message: 'COOKIE_SAMESITE غير صالح في Worker.' },
            500,
            origin
          );
        }

        const secureAttrs = [
          `${cookieName}=${encodeURIComponent(token)}`,
          'Path=/',
          'HttpOnly',
          'Secure',
          `SameSite=${sameSite}`,
          'Max-Age=1800',
        ].join('; ');

        const headers = {
          ...corsHeaders(origin),
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'set-cookie': secureAttrs,
        };

        // لا يتم إرسال Token للمتصفح
        return new Response(
          JSON.stringify({ ok: true }),
          {
            status: 200,
            headers,
          }
        );
      }

      lastStatus = res.status;
    } catch (_) {
      lastStatus = 502;
    }
  }

  return json(
    {
      message:
        lastStatus === 401
          ? 'بيانات الدخول غير صحيحة.'
          : 'تعذّر الاتصال بPocketBase.',
    },
    lastStatus,
    origin
  );
}

export default {
  async fetch(request, env) {
    const publicUrl = new URL(request.url);
    if (publicUrl.pathname === PUBLIC_PREFIX || publicUrl.pathname.startsWith(PUBLIC_PREFIX + '/')) {
      return handlePublic(request, env, publicUrl);
    }

    const origin = allowedOrigin(request, env);

    // CORS Preflight
    if (request.method === 'OPTIONS') {
      if (!origin) {
        return new Response(null, {
          status: 403,
        });
      }

      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin),
      });
    }

    // Allowed HTTP methods
    if (
      request.method !== 'GET' &&
      request.method !== 'POST' &&
      request.method !== 'PATCH' &&
      request.method !== 'PUT' &&
      request.method !== 'DELETE'
    ) {
      return json(
        { message: 'Method not allowed' },
        405,
        origin
      );
    }

    const hasOrigin = request.headers.has('Origin');

    // أي Origin غير مسموح يتم رفضه
    if (hasOrigin && !origin) {
      return new Response('Forbidden origin', {
        status: 403,
      });
    }

    // جميع العمليات الحساسة يجب أن تأتي من Origin معروف.
    // هذا يمنع CSRF حتى عندما تكون جلسة الإدارة داخل Cookie HttpOnly.
    if (
      ['POST', 'PATCH', 'PUT', 'DELETE'].includes(
        request.method
      ) &&
      !origin
    ) {
      return new Response(
        'Missing or forbidden Origin',
        {
          status: 403,
        }
      );
    }

    const url = new URL(request.url);

    // Health check
    if (url.pathname === '/health') {
      return json(
        {
          ok: true,
          service: 'waznah-admin-bff',
        },
        200,
        origin
      );
    }

    // Authentication
    if (
      url.pathname === '/auth' &&
      request.method === 'POST'
    ) {
      return authenticate(
        request,
        env,
        origin
      );
    }

    // Logout
    if (url.pathname === '/logout') {
      const cookieName =
        env.COOKIE_NAME || DEFAULT_COOKIE;

      const sameSite =
        String(env.COOKIE_SAMESITE || 'Strict');

      const headers = {
        ...corsHeaders(origin),
        'set-cookie':
          `${cookieName}=; ` +
          `Path=/; ` +
          `HttpOnly; ` +
          `Secure; ` +
          `SameSite=${sameSite}; ` +
          `Max-Age=0`,
        'content-type':
          'application/json; charset=utf-8',
      };

      return new Response(
        JSON.stringify({ ok: true }),
        {
          status: 200,
          headers,
        }
      );
    }

    // Only /api/* can be proxied
    const path = safePath(url.pathname);

    if (!path) {
      return json(
        { message: 'Not found' },
        404,
        origin
      );
    }

    // Read session cookie
    const cookies = parseCookies(
      request.headers.get('Cookie')
    );

    const cookieName =
      env.COOKIE_NAME || DEFAULT_COOKIE;

    const token = cookies[cookieName];

    if (!token) {
      return json(
        { message: 'انتهت جلسة الإدارة.' },
        401,
        origin
      );
    }

    const base = pbBase(env);

    if (!base) {
      return json(
        { message: 'PB_URL غير مضبوط في Worker.' },
        500,
        origin
      );
    }

    // Clone incoming headers
    const headers = new Headers(request.headers);

    // Convert HttpOnly session cookie back to
    // PocketBase Authorization header
    headers.set(
      'Authorization',
      `Bearer ${decodeURIComponent(token)}`
    );

    // Never forward browser session/cross-origin headers
    headers.delete('cookie');
    headers.delete('origin');
    headers.delete('host');

    // مهم جدًا:
    // يمنع ngrok من إعادة صفحة ERR_NGROK_6024
    // بدل استجابة PocketBase JSON.
    headers.set(
      NGROK_SKIP_HEADER,
      'true'
    );

    const upstream = await fetch(
      base + path + url.search,
      {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(
          request.method
        )
          ? undefined
          : request.body,
      }
    );

    const out = new Response(
      upstream.body,
      upstream
    );

    // CORS
    if (origin) {
      Object.entries(
        corsHeaders(origin)
      ).forEach(([k, v]) => {
        out.headers.set(k, v);
      });
    }

    // Security headers
    out.headers.set(
      'cache-control',
      'no-store'
    );

    out.headers.set(
      'x-content-type-options',
      'nosniff'
    );

    out.headers.set(
      'referrer-policy',
      'no-referrer'
    );

    return out;
  },
};