import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, Unique, UpdateDateColumn } from "typeorm";

import type { AnnotationAuthorKind, AnnotationKind } from "../../libs/canonical/src/generated.js";

import { TenantEntity } from "./base.js";

@Entity("annotations")
export class AnnotationEntity extends TenantEntity {
  @Index()
  @Column("uuid")
  sessionId!: string;

  @Column("uuid", { nullable: true })
  turnId!: string | null;

  @Column("uuid", { nullable: true })
  blockId!: string | null;

  @Column("text")
  kind!: AnnotationKind;

  @Column("jsonb")
  value!: Record<string, unknown>;

  /** Who wrote it, stamped from the credential on create. Null for rows written before authors were recorded. */
  @Column("text", { nullable: true })
  authorKind!: AnnotationAuthorKind | null;

  @Column("text", { nullable: true })
  authorId!: string | null;

  @Column("text", { nullable: true })
  authorName!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}

@Entity("collections")
export class CollectionEntity extends TenantEntity {
  @Column("text")
  name!: string;

  @Column("text", { nullable: true })
  description!: string | null;

  @Column("uuid", { nullable: true })
  teamId!: string | null;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}

/** A person's correction to one project, under a key the web app derives from paths. */
@Entity("project_overrides")
export class ProjectOverrideEntity {
  @PrimaryColumn("uuid")
  tenantId!: string;

  @PrimaryColumn("text")
  key!: string;

  @Column("text", { nullable: true })
  displayName!: string | null;

  @Column("text", { array: true, default: () => "'{}'" })
  aliases!: string[];

  @Column("boolean", { default: false })
  hidden!: boolean;

  @Column("timestamptz")
  updatedAt!: Date;
}

@Entity("collection_sessions")
@Unique(["tenantId", "collectionId", "sessionId"])
export class CollectionSessionEntity extends TenantEntity {
  @Index()
  @Column("uuid")
  collectionId!: string;

  @Index()
  @Column("uuid")
  sessionId!: string;
}
