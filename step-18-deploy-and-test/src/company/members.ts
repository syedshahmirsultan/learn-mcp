import { env } from "cloudflare:workers";
import { getAuth } from "../auth";
import type { CompanyRole } from "../auth/create-auth";
import type { TenantContext } from "../tenant";

/**
 * Companies and members, written through Better Auth's DATABASE ADAPTER.
 *
 * The organization plugin's endpoints (/organization/invite-member and so on)
 * expect a signed-in BROWSER session. An MCP call has no session: it has an
 * OAuth access token for one company. So the tools don't call those
 * endpoints; they write the same rows through the adapter, which keeps
 * Better Auth's own field names and id generation, and they do the checks
 * the endpoints would do themselves:
 *   - the caller is an admin (the TOOL checks ctx.role first, read from D1 on
 *     this request),
 *   - every row is for ctx.orgId, from the verified token, never from input.
 *
 * Accepting an invitation is different: the invitee does that in a browser,
 * signed in, on /accept-invitation (src/auth/pages.ts), which calls the
 * plugin's own /organization/accept-invitation endpoint. That endpoint only
 * accepts for a signed-in user whose VERIFIED email matches the invitation
 * (requireEmailVerificationOnInvitation in create-auth.ts).
 */

/** How long an invitation stays open. */
const INVITATION_DAYS = 7;

export interface MyCompany {
  orgId: string;
  name: string;
  role: CompanyRole;
  current: boolean;
}

/** Every company the caller belongs to, marking the one this connection is for. */
export async function listMyCompanies(ctx: TenantContext): Promise<MyCompany[]> {
  const { results } = await env.AUTH_DB.prepare(
    `SELECT o.id AS orgId, o.name AS name, m.role AS role
       FROM member m JOIN organization o ON o.id = m.organizationId
      WHERE m.userId = ?1
      ORDER BY o.name`,
  )
    .bind(ctx.userId)
    .all<{ orgId: string; name: string; role: string }>();
  return results.map((r) => ({
    orgId: r.orgId,
    name: r.name,
    role: r.role === "admin" ? "admin" : "member",
    current: r.orgId === ctx.orgId,
  }));
}

export class MemberError extends Error {}

export interface Invitation {
  invitationId: string;
  email: string;
  role: CompanyRole;
  expiresAt: string;
  acceptUrl: string;
  alreadyPending: boolean;
}

/** Records a pending invitation to the caller's company. Admin-only: the tool checks the role. */
export async function inviteMember(ctx: TenantContext, email: string, role: CompanyRole): Promise<Invitation> {
  const { adapter } = await getAuth().$context;
  const normalized = email.trim().toLowerCase();

  // Already a member of THIS company? (Only this company's members are looked at.)
  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: normalized }] });
  if (user) {
    const member = await adapter.findOne({
      model: "member",
      where: [
        { field: "organizationId", value: ctx.orgId },
        { field: "userId", value: user.id },
      ],
    });
    if (member) throw new MemberError(`${normalized} is already a member of this company.`);
  }

  const acceptUrl = (id: string) => `${env.BETTER_AUTH_URL.replace(/\/$/, "")}/accept-invitation?id=${encodeURIComponent(id)}`;

  // A pending, unexpired invitation for the same email: hand it back instead
  // of making a second one, so calling twice is harmless.
  const pending = await adapter.findMany<{ id: string; role: string | null; expiresAt: Date }>({
    model: "invitation",
    where: [
      { field: "organizationId", value: ctx.orgId },
      { field: "email", value: normalized },
      { field: "status", value: "pending" },
    ],
  });
  const open = pending.find((i) => new Date(i.expiresAt) > new Date());
  if (open) {
    return {
      invitationId: open.id,
      email: normalized,
      role: open.role === "admin" ? "admin" : "member",
      expiresAt: new Date(open.expiresAt).toISOString(),
      acceptUrl: acceptUrl(open.id),
      alreadyPending: true,
    };
  }

  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 24 * 60 * 60 * 1000);
  const created = await adapter.create<{ id: string }>({
    model: "invitation",
    data: {
      organizationId: ctx.orgId,
      email: normalized,
      role,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      inviterId: ctx.userId,
    },
  });
  return {
    invitationId: created.id,
    email: normalized,
    role,
    expiresAt: expiresAt.toISOString(),
    acceptUrl: acceptUrl(created.id),
    alreadyPending: false,
  };
}

/** This company's member with this email. The same error whether or not the account exists anywhere. */
export async function findMember(ctx: TenantContext, email: string): Promise<{ memberId: string; userId: string; email: string; role: CompanyRole }> {
  const { adapter } = await getAuth().$context;
  const normalized = email.trim().toLowerCase();
  const notMember = new MemberError(`${normalized} is not a member of this company.`);

  const user = await adapter.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: normalized }] });
  if (!user) throw notMember;
  if (user.id === ctx.userId) {
    throw new MemberError("You can't remove yourself. Ask another admin of this company to remove you.");
  }
  const member = await adapter.findOne<{ id: string; role: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: ctx.orgId },
      { field: "userId", value: user.id },
    ],
  });
  if (!member) throw notMember;
  return { memberId: member.id, userId: user.id, email: normalized, role: member.role === "admin" ? "admin" : "member" };
}

/**
 * Removes a member from the caller's company. Admin-only: the tool checks the
 * role. The removed person loses access on their NEXT call, because every
 * request re-reads membership from D1 (src/tenant/resolve.ts). Their saved
 * consents and refresh tokens for this company are also revoked, so their
 * app can't quietly get a new token for it (book lesson 18.14).
 */
export async function removeMember(ctx: TenantContext, email: string): Promise<{ email: string; role: CompanyRole }> {
  const { adapter } = await getAuth().$context;
  const member = await findMember(ctx, email);

  await adapter.delete({ model: "member", where: [{ field: "id", value: member.memberId }] });
  // Their consent for this company, and refresh tokens minted for it.
  const forThisCompany = [
    { field: "userId", value: member.userId },
    { field: "referenceId", value: ctx.orgId },
  ];
  await adapter.deleteMany({ model: "oauthConsent", where: forThisCompany });
  await adapter.updateMany({ model: "oauthRefreshToken", where: forThisCompany, update: { revoked: new Date() } });

  return { email: member.email, role: member.role };
}
