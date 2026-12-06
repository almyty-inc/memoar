import { Column, CreateDateColumn, Entity, Index } from "typeorm";

import { IdentifiedEntity } from "./base.js";

/** Where a device sign-in stands. `redeemed` means its token has been handed out. */
export type DeviceAuthorizationStatus = "pending" | "approved" | "denied" | "redeemed";

/**
 * One device sign-in (RFC 8628): a CLI asking to be signed in, and the browser
 * session that answered.
 *
 * Only a hash of the device code is kept. The device code is the credential
 * the CLI redeems for a token, so a leaked row must not be one. The user code
 * is kept as typed: it is useless without a signed-in browser to approve it,
 * and approving binds it to that browser's own account.
 *
 * Not under row-level security. A row is found by its codes before any tenant
 * is bound to it, and it holds no session content.
 */
@Entity("device_authorizations")
export class DeviceAuthorizationEntity extends IdentifiedEntity {
  @Index({ unique: true })
  @Column("text")
  deviceCodeHash!: string;

  @Index({ unique: true })
  @Column("text")
  userCode!: string;

  @Column("text")
  clientName!: string;

  @Column("text", { default: "pending" })
  status!: DeviceAuthorizationStatus;

  /** The account that approved or denied it. */
  @Column("uuid", { nullable: true })
  userId!: string | null;

  @Column("uuid", { nullable: true })
  tenantId!: string | null;

  /** Seconds the client is asked to wait between polls. */
  @Column("integer")
  interval!: number;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @Index()
  @Column("timestamptz")
  expiresAt!: Date;

  @Column("timestamptz", { nullable: true })
  lastPolledAt!: Date | null;

  @Column("timestamptz", { nullable: true })
  decidedAt!: Date | null;
}
