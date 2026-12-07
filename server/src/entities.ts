// Entity definitions, grouped by domain. The canonical content tables
// (sessions, turns, content_blocks) are generated from the canonical model.
export * from "./entities/base.js";
export * from "./entities/identity.js";
export * from "./entities/machines.js";
export * from "./entities/curation.js";
export * from "./entities/sharing.js";
export * from "./entities/operations.js";
export * from "./entities/device.js";
export * from "./entities/refresh.js";
export * from "./entities/public-shares.js";
export * from "./entities/mcp-oauth.js";
export { ContentBlockEntity, MemoryDocumentEntity, MemoryRevisionEntity, SessionEntity, TurnEntity } from "../libs/canonical/src/orm.generated.js";
export type { ContentBlockRow, MemoryDocumentRow, MemoryRevisionRow, SessionRow, TurnRow } from "../libs/canonical/src/orm.generated.js";

import { ContentBlockEntity, MemoryDocumentEntity, MemoryRevisionEntity, SessionEntity, TurnEntity } from "../libs/canonical/src/orm.generated.js";
import { AnnotationEntity, CollectionEntity, CollectionSessionEntity, ProjectOverrideEntity } from "./entities/curation.js";
import { ApiKeyEntity, AuthIdentityEntity, AuthSessionEntity, BillingAccountEntity, BillingSubscriptionEntity, OrganizationEntity, TeamEntity, TeamMemberEntity, TeamShareOptinEntity, UserEntity } from "./entities/identity.js";
import { DeviceAuthorizationEntity } from "./entities/device.js";
import { RefreshTokenEntity } from "./entities/refresh.js";
import { PublicShareEntity, PublicShareSlugEntity } from "./entities/public-shares.js";
import { OAuthAuthorizationEntity, OAuthClientEntity, OAuthGrantEntity, OAuthRefreshTokenEntity } from "./entities/mcp-oauth.js";
import { MachineCommandEntity, MachineEntity, MachineTokenEntity } from "./entities/machines.js";
import { AccountSettingsEntity, ArtifactSessionEntity, JobEntity, RawArtifactEntity, SessionIdentityEntity } from "./entities/operations.js";
import { RedactionReviewEntity, ShareGrantEntity, ShareTokenEntity, TransferEntity, TransferOfferEntity } from "./entities/sharing.js";

export const ENTITIES = [
  UserEntity,
  OrganizationEntity,
  TeamEntity,
  AuthSessionEntity,
  AuthIdentityEntity,
  ApiKeyEntity,
  MachineEntity,
  MachineTokenEntity,
  SessionEntity,
  TurnEntity,
  ContentBlockEntity,
  MemoryDocumentEntity,
  MemoryRevisionEntity,
  AnnotationEntity,
  CollectionEntity,
  CollectionSessionEntity,
  ProjectOverrideEntity,
  RawArtifactEntity,
  RedactionReviewEntity,
  ShareGrantEntity,
  TransferEntity,
  JobEntity,
  AccountSettingsEntity,
  BillingAccountEntity,
  BillingSubscriptionEntity,
  SessionIdentityEntity,
  TransferOfferEntity,
  ShareTokenEntity,
  TeamMemberEntity,
  TeamShareOptinEntity,
  MachineCommandEntity,
  ArtifactSessionEntity,
  DeviceAuthorizationEntity,
  RefreshTokenEntity,
  PublicShareEntity,
  PublicShareSlugEntity,
  OAuthClientEntity,
  OAuthAuthorizationEntity,
  OAuthGrantEntity,
  OAuthRefreshTokenEntity,
] as const;
