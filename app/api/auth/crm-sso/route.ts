import { randomBytes } from "crypto"
import { NextResponse } from "next/server"

import { prisma } from "@/lib/prisma"
import type { User } from "@/lib/auth-types"
import { setSessionCookieOnResponse } from "@/lib/server-auth"
import { verifyCrmSsoToken } from "@/lib/crm-sso"

export async function GET(request: Request) {
  // Nunca deriva o host do redirect a partir de request.url: atrás de um proxy
  // reverso (ex.: EasyPanel) isso pode resolver pro endereço de bind do
  // container (0.0.0.0:80) em vez do domínio público.
  const appUrl = process.env.APP_URL
  if (!appUrl) {
    return new NextResponse("APP_URL not configured", { status: 500 })
  }

  const redirect = (path: string) => NextResponse.redirect(new URL(path, appUrl))

  const requestUrl = new URL(request.url)
  const token = requestUrl.searchParams.get("crm_sso_token")

  if (!token) {
    return redirect("/login?error=sso_invalid")
  }

  const payload = verifyCrmSsoToken(token)
  if (!payload) {
    return redirect("/login?error=sso_invalid")
  }

  const email = payload.email.trim().toLowerCase()
  if (!email.includes("@")) {
    return redirect("/login?error=sso_invalid")
  }

  // Quem foi cadastrado no CRM entra direto: o token só é emitido pelo CRM
  // para membro ativo e vem assinado com o segredo compartilhado. Na primeira
  // vez o usuário é criado aqui como Consultor (papel mínimo; Admin promove
  // depois se precisar). A senha é um valor aleatório fora do formato pbkdf2,
  // então essa conta só entra pelo CRM, nunca pelo formulário de login.
  // upsert evita erro de e-mail duplicado com dois cliques ao mesmo tempo, e
  // update vazio nunca mexe em papel/equipe de quem já existe.
  const name = payload.name?.trim() || email.split("@")[0]
  const dbUser = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      email,
      name,
      role: "Consultor",
      teamId: null,
      photoUrl: null,
      passwordHash: `crm-sso-only$${randomBytes(32).toString("hex")}`,
    },
  })

  const user: User = {
    uid: dbUser.id,
    email: dbUser.email,
    profile: {
      name: dbUser.name,
      role: dbUser.role as any,
      teamId: dbUser.teamId ?? undefined,
      photoUrl: dbUser.photoUrl ?? undefined,
    },
  }

  const response = redirect("/app")
  setSessionCookieOnResponse(response, user)
  return response
}
