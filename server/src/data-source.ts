import { DataSource } from "typeorm";
import { hashSecret } from "./auth.js";
import { bootstrapAccount, PASSWORD_SCOPES, type BootstrapAccount } from "./bootstrap-account.js";
import { AuthIdentityEntity, ENTITIES, UserEntity } from "./entities.js";
import { Initial1700000000000 } from "./migrations/1700000000000-Initial.js";
import { CredentialBilling1700000001000 } from "./migrations/1700000001000-CredentialBilling.js";
import { SessionIdentity1700000002000 } from "./migrations/1700000002000-SessionIdentity.js";
import { TransferOffers1700000003000 } from "./migrations/1700000003000-TransferOffers.js";
import { ReviewMaskSnapshot1700000004000 } from "./migrations/1700000004000-ReviewMaskSnapshot.js";
import { ArtifactSessions1700000005000 } from "./migrations/1700000005000-ArtifactSessions.js";
import { TenantSettings1700000006000 } from "./migrations/1700000006000-TenantSettings.js";
import { ShareTokens1700000007000 } from "./migrations/1700000007000-ShareTokens.js";
import { TeamScope1700000008000 } from "./migrations/1700000008000-TeamScope.js";
import { MachineCommands1700000009000 } from "./migrations/1700000009000-MachineCommands.js";
import { AppRole1700000010000 } from "./migrations/1700000010000-AppRole.js";
import { MemoryDocuments1700000011000 } from "./migrations/1700000011000-MemoryDocuments.js";
import { TenantProviderCredentials1700000012000 } from "./migrations/1700000012000-TenantProviderCredentials.js";
import { OAuthIdentities1700000013000 } from "./migrations/1700000013000-OAuthIdentities.js";
import { TeamInvitations1700000014000 } from "./migrations/1700000014000-TeamInvitations.js";
import { TeamShareOptins1700000015000 } from "./migrations/1700000015000-TeamShareOptins.js";
import { MemoryRedaction1700000016000 } from "./migrations/1700000016000-MemoryRedaction.js";
import { MachineInstallation1700000017000 } from "./migrations/1700000017000-MachineInstallation.js";
import { MachineRetirement1700000018000 } from "./migrations/1700000018000-MachineRetirement.js";
import { SessionCutoff1700000019000 } from "./migrations/1700000019000-SessionCutoff.js";
import { ForeignRowIds1700000020000 } from "./migrations/1700000020000-ForeignRowIds.js";
import { SourcePathUtf81700000021000 } from "./migrations/1700000021000-SourcePathUtf8.js";
import { SessionRowIndexes1700000022000 } from "./migrations/1700000022000-SessionRowIndexes.js";
import { DeviceAuthorizations1700000023000 } from "./migrations/1700000023000-DeviceAuthorizations.js";
import { RefreshTokens1700000024000 } from "./migrations/1700000024000-RefreshTokens.js";
import { SessionActivityDates1700000025000 } from "./migrations/1700000025000-SessionActivityDates.js";
import { ProjectOverrides1700000026000 } from "./migrations/1700000026000-ProjectOverrides.js";
import { MemoryChangedAt1700000027000 } from "./migrations/1700000027000-MemoryChangedAt.js";
import { DistillationBaseUrl1700000028000 } from "./migrations/1700000028000-DistillationBaseUrl.js";
import { McpOAuth1700000029000 } from "./migrations/1700000029000-McpOAuth.js";
import { PublicShares1700000030000 } from "./migrations/1700000030000-PublicShares.js";
import { AnnotationAuthor1700000031000 } from "./migrations/1700000031000-AnnotationAuthor.js";
import { AttachmentFiles1700000032000 } from "./migrations/1700000032000-AttachmentFiles.js";
import { SessionListStats1700000033000 } from "./migrations/1700000033000-SessionListStats.js";
import { FullTextUnderRls1700000034000 } from "./migrations/1700000034000-FullTextUnderRls.js";
import { SessionPassages1700000035000 } from "./migrations/1700000035000-SessionPassages.js";

import { PrivateSessionFiles1700000036000 } from "./migrations/1700000036000-PrivateSessionFiles.js";
import { NoteSourceSpans1700000037000 } from "./migrations/1700000037000-NoteSourceSpans.js";
import { RecallCandidates1700000038000 } from "./migrations/1700000038000-RecallCandidates.js";
import { PassageTermStats1700000039000 } from "./migrations/1700000039000-PassageTermStats.js";
import { CommitLinks1700000040000 } from "./migrations/1700000040000-CommitLinks.js";

export const MIGRATIONS = [
  Initial1700000000000, CredentialBilling1700000001000, SessionIdentity1700000002000,
  TransferOffers1700000003000, ReviewMaskSnapshot1700000004000, ArtifactSessions1700000005000,
  TenantSettings1700000006000, ShareTokens1700000007000, TeamScope1700000008000,
  MachineCommands1700000009000, AppRole1700000010000, MemoryDocuments1700000011000,
  TenantProviderCredentials1700000012000, OAuthIdentities1700000013000,
  TeamInvitations1700000014000, TeamShareOptins1700000015000,
  MemoryRedaction1700000016000, MachineInstallation1700000017000, MachineRetirement1700000018000,
  SessionCutoff1700000019000, ForeignRowIds1700000020000, SourcePathUtf81700000021000,
  SessionRowIndexes1700000022000, DeviceAuthorizations1700000023000, RefreshTokens1700000024000,
  SessionActivityDates1700000025000, ProjectOverrides1700000026000, MemoryChangedAt1700000027000,
  DistillationBaseUrl1700000028000, McpOAuth1700000029000, PublicShares1700000030000,
  AnnotationAuthor1700000031000, AttachmentFiles1700000032000, SessionListStats1700000033000,
  FullTextUnderRls1700000034000, SessionPassages1700000035000, PrivateSessionFiles1700000036000,
  NoteSourceSpans1700000037000, RecallCandidates1700000038000, PassageTermStats1700000039000,
  CommitLinks1700000040000,
];

/** A connection that runs no migrations and creates no account, for operator tools. */
export function dataSourceFor(url: string): DataSource {
  return new DataSource({
    type: "postgres",
    url,
    entities: [...ENTITIES],
    migrations: MIGRATIONS,
    synchronize: false,
    migrationsRun: false,
    logging: process.env.TYPEORM_LOGGING === "true",
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : false,
  });
}

/**
 * Creates the first account, once.
 *
 * Deliberately not an upsert: the password hash carries a fresh random salt
 * every time it is computed, so an upsert would rewrite the row on every boot —
 * and would put the environment's password back over one the owner had since
 * changed. An account that already exists is left exactly as it is.
 */
export async function createBootstrapAccount(dataSource: DataSource, account: BootstrapAccount): Promise<boolean> {
  const identities = dataSource.getRepository(AuthIdentityEntity);
  const existing = await identities.findOneBy({ kind: "password", lookupKey: account.email });
  if (existing) return false;

  const secretHash = hashSecret(account.password);
  await dataSource.getRepository(UserEntity).save({
    id: account.userId,
    email: account.email,
    displayName: account.displayName,
    passwordHash: secretHash,
  });
  await identities.save({
    id: account.identityId,
    kind: "password",
    lookupKey: account.email,
    tenantId: account.tenantId,
    userId: account.userId,
    secretHash,
    scopes: PASSWORD_SCOPES,
    machineId: null, expiresAt: null, revokedAt: null, lastUsedAt: null,
  });
  return true;
}

export async function dataSourceFactory(): Promise<DataSource | null> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    if (process.env.NODE_ENV === "production") throw new Error("DATABASE_URL is required in production");
    return null;
  }
  // DDL needs an owner/superuser, but the runtime connection must NOT be one:
  // FORCE ROW LEVEL SECURITY is bypassed by superusers, which would silently
  // disable every tenant policy. Migrations therefore run on their own
  // connection when MIGRATION_DATABASE_URL is supplied.
  if (process.env.MEMOAR_RUN_MIGRATIONS !== "false") {
    const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? url;
    const migrator = dataSourceFor(migrationUrl);
    await migrator.initialize();
    try {
      await migrator.runMigrations({ transaction: "all" });
    } finally {
      await migrator.destroy();
    }
  }
  const dataSource = dataSourceFor(url);
  await dataSource.initialize();
  // The first account, when the operator asked for one. An archive nobody can
  // sign in to is useless, and an archive with a published password on it is
  // worse; the credentials come from the environment and nothing is created
  // without them.
  const account = bootstrapAccount();
  if (account) await createBootstrapAccount(dataSource, account);
  return dataSource;
}
