// Exige usuário/senha (HTTP Basic Auth) em todas as rotas do site.
// Credenciais vêm das variáveis de ambiente do Netlify: BASIC_AUTH_USER e BASIC_AUTH_PASS.
const enc = new TextEncoder();
const sameStr = (a, b) => {   // comparação em tempo constante
  const x = enc.encode(a), y = enc.encode(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] || 0) ^ (y[i] || 0);
  return d === 0;
};

export default async (req, context) => {
  const user = Netlify.env.get('BASIC_AUTH_USER');
  const pass = Netlify.env.get('BASIC_AUTH_PASS');
  if (!user || !pass) return new Response('Autenticação não configurada.', { status: 503 });

  const h = req.headers.get('authorization') || '';
  if (h.startsWith('Basic ')) {
    let decoded = '';
    try { decoded = new TextDecoder().decode(Uint8Array.from(atob(h.slice(6)), c => c.charCodeAt(0))); } catch {}
    const i = decoded.indexOf(':');
    if (i >= 0 && sameStr(decoded.slice(0, i), user) && sameStr(decoded.slice(i + 1), pass)) return context.next();
  }
  return new Response('Acesso restrito.', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Mapao A4", charset="UTF-8"', 'Cache-Control': 'no-store' },
  });
};

export const config = { path: '/*' };
