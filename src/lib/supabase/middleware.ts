import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit } from "@vercel/firewall";
import { checkRateLimiteLocal } from "@/lib/rateLimit";

function obterIp(request: NextRequest): string {
  const encaminhado = request.headers.get("x-forwarded-for");
  if (encaminhado) return encaminhado.split(",")[0].trim();
  return request.headers.get("x-real-ip") ?? "desconhecido";
}

export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const ehRotaAuth = path.startsWith("/api/auth");
  // Formulário público de anamnese (F2) — sem login por definição, o link é
  // enviado direto ao paciente. clinicaId vem só do slug da URL, nunca de
  // sessão/cookie.
  const ehRotaFormularioPublico = path.startsWith("/api/f/");
  // Rotas de cron (2026-08-14) — chamadas pela Vercel Cron ou por um cron
  // externo (nunca por um usuário logado), autenticadas pelo próprio secret
  // de cada rota (CRON_SECRET via "Authorization: Bearer" ou "x-cron-secret",
  // ver cron/sincronizacao/route.ts). Sem esta exceção, toda chamada de cron
  // seria barrada aqui com 401 antes de chegar à checagem do secret, porque
  // nunca carrega cookie de sessão Supabase — achado ao expor
  // /api/cron/sincronizacao pra um chamador externo (ver ARCHITECTURE.md §9).
  const ehRotaCron = path.startsWith("/api/cron/");
  // Aviso de gravação (§10.26): chamado pelo Apps Script do Google, sem
  // cookie; a rota confere o x-cron-secret, como as de cron.
  const ehRotaGravacaoMovida = path === "/api/gravacao-movida";
  // Curso Voz Exponencial (§18): formulário do site e webhook da InfinitePay,
  // sem cookie por definição.
  const ehRotaCurso = path.startsWith("/api/curso/");
  const ip = obterIp(request);

  // /api/auth (login/signup) é o alvo mais óbvio de força bruta, por isso
  // tem um limite bem mais apertado que o resto da API.
  const idLimite = ehRotaAuth ? "api-auth" : "api-geral";
  const { max, janelaMs } = ehRotaAuth ? { max: 20, janelaMs: 60_000 } : { max: 120, janelaMs: 60_000 };

  // Camada 1: Vercel Firewall — só tem efeito se existir uma regra com o
  // mesmo ID configurada no dashboard (Security > Firewall). Sem a regra,
  // retorna rateLimited: false e caímos só no fallback local.
  const doFirewall = await checkRateLimit(idLimite, { rateLimitKey: ip, request }).catch(
    () => ({ rateLimited: false as const })
  );
  // Camada 2: fallback em memória local, sempre ativo.
  const permitidoLocal = checkRateLimiteLocal(`${idLimite}:${ip}`, max, janelaMs);

  if (doFirewall.rateLimited || !permitidoLocal) {
    return NextResponse.json({ erro: "muitas requisições, tente novamente em instantes" }, { status: 429 });
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();

  // rotas de API protegidas exigem login (exceto /api/auth e /api/f/*)
  const rotaProtegida = path.startsWith("/api/") && !ehRotaAuth && !ehRotaFormularioPublico && !ehRotaCron && !ehRotaGravacaoMovida && !ehRotaCurso;

  if (rotaProtegida && !user) {
    return NextResponse.json({ erro: "não autenticado" }, { status: 401 });
  }

  return supabaseResponse;
}
