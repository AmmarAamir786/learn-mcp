import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { type BetterAuthOptions, betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isTrustedApp } from "./client-metadata";

// The name of the company inside the token. Custom names are written like web addresses, so they can't clash.
export const COMPANY_CLAIM = "https://stockroom.example/org_id";

export type Role = "admin" | "member";

// The person's role in a company right now, or null if they are not in it.
export async function getRole(db: D1Database, userId: string, orgId: string) {
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  return row.role === "admin" ? "admin" : "member";
}

// Every person needs a company. On the first sign-in we create a personal one, with them as its admin.
async function getOrCreateCompany(db: D1Database, userId: string) {
  const find = () =>
    db
      .prepare("SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1")
      .bind(userId)
      .first<string>("organizationId");
  const existing = await find();
  if (existing) return existing;

  const orgId = crypto.randomUUID();
  const now = new Date().toISOString();
  // A batch saves both rows or neither, so nobody ends up with half a company.
  await db.batch([
    db
      .prepare("INSERT INTO organization (id, name, slug, createdAt) SELECT ?, name || '''s company', ?, ? FROM user WHERE id = ?")
      .bind(orgId, `personal-${userId}`, now, userId),
    db
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), orgId, userId, now),
  ]);
  return orgId;
}

type Settings = { db: D1Database; url: string; secret: string };

// Everything Better Auth needs to know. auth.cli.ts uses the same settings to create the database tables.
export function authOptions({ db, url, secret }: Settings) {
  return {
    baseURL: url,
    secret,
    database: db as BetterAuthOptions["database"],
    emailAndPassword: { enabled: true },
    // Slows down anyone guessing passwords. The counts are in the database because Workers keep no memory.
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    // Switches off a second kind of token that we don't use.
    disabledPaths: ["/token"],
    databaseHooks: {
      session: {
        create: {
          before: async (session) => ({
            data: { ...session, activeOrganizationId: await getOrCreateCompany(db, session.userId) },
          }),
        },
      },
    },
    plugins: [
      // Signs the tokens, so nobody can fake or change one.
      jwt({ disableSettingJwtHeader: true }),
      // Adds companies, members and roles.
      organization({
        creatorRole: "admin",
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        // We don't check that people own their email address yet, so an email alone can't accept an invitation.
        requireEmailVerificationOnInvitation: true,
      }),
      // Makes this server the place where Claude and ChatGPT ask people to sign in.
      mcp({
        resource: `${url}/mcp`,
        loginPage: "/sign-in",
        consentPage: "/consent",
        // The older way for an app to introduce itself, kept for apps that don't support the new way (cimd, below).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        // Someone in more than one company chooses which one to connect.
        postLogin: {
          page: "/choose-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const { results } = await db
              .prepare("SELECT organizationId FROM member WHERE userId = ?")
              .bind(user.id)
              .all<{ organizationId: string }>();
            const chosen = results.some((row) => row.organizationId === session.activeOrganizationId);
            return !chosen || (results.length > 1 && !isContinuation);
          },
          consentReferenceId: ({ session }) => session.activeOrganizationId as string | undefined,
        },
        // Writes the chosen company into the token. Someone who has left the company gets no token.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await getRole(db, user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "You are not in this company." });
          }
          return { [COMPANY_CLAIM]: referenceId };
        },
      }),
      // The new way for an app to introduce itself: its ID is a web address that describes it.
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource: fetchClientMetadata,
        isMetadataDocumentUrlAllowed: isTrustedApp,
      }),
    ],
  } satisfies BetterAuthOptions;
}

// Created for every request, because Workers can't share a database connection between requests.
export function createAuth(env: Env) {
  return betterAuth(authOptions({ db: env.DB, url: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET }));
}
export type Auth = ReturnType<typeof createAuth>;
