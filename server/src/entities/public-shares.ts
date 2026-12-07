import { Column, CreateDateColumn, Entity, Index } from "typeorm";

import type { PublicSessionView, PublicShareOptions } from "../public-shares/public-share.records.js";
import { IdentifiedEntity, TenantEntity } from "./base.js";

/** A published session page and its snapshot. Under forced RLS: it holds session content. */
@Entity("public_shares")
export class PublicShareEntity extends TenantEntity {
  @Index()
  @Column("uuid")
  sessionId!: string;

  @Column("text")
  slug!: string;

  @Column("text")
  status!: "active" | "unpublished";

  @Column("jsonb")
  options!: PublicShareOptions;

  @Column("jsonb", { nullable: true })
  snapshot!: PublicSessionView | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @Column("timestamptz")
  publishedAt!: Date;

  @Column("timestamptz", { nullable: true })
  expiresAt!: Date | null;

  @Column("integer", { default: 0 })
  viewCount!: number;
}

/**
 * Cross-tenant slug lookup. Not under RLS, like `share_tokens`: a visitor has
 * no tenant, so the slug has to name one. It holds the slug, the tenant and
 * the share id, and no session content.
 */
@Entity("public_share_slugs")
export class PublicShareSlugEntity extends IdentifiedEntity {
  @Index({ unique: true })
  @Column("text")
  slug!: string;

  @Column("uuid")
  tenantId!: string;
}
