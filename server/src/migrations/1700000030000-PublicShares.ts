import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Public session pages.
 *
 * `public_shares` holds the snapshot a visitor reads, so it is tenant data
 * under forced RLS like every content table. `public_share_slugs` maps the
 * slug in the address to its tenant and share and holds nothing else. It is
 * not under RLS for the reason `share_tokens` is not: a visitor has no tenant,
 * and the slug is what names one. `test/rls.test.ts` lists it.
 */
export class PublicShares1700000030000 implements MigrationInterface {
  name = "PublicShares1700000030000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE public_shares (
        "id" uuid PRIMARY KEY,
        "tenantId" uuid NOT NULL,
        "sessionId" uuid NOT NULL,
        "slug" text NOT NULL,
        "status" text NOT NULL,
        "options" jsonb NOT NULL,
        "snapshot" jsonb,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "publishedAt" timestamptz NOT NULL,
        "expiresAt" timestamptz,
        "viewCount" integer NOT NULL DEFAULT 0
      )
    `);
    await queryRunner.query(`CREATE INDEX public_shares_tenant_idx ON public_shares ("tenantId")`);
    await queryRunner.query(`CREATE INDEX public_shares_session_idx ON public_shares ("sessionId")`);
    await queryRunner.query(`ALTER TABLE public_shares ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE public_shares FORCE ROW LEVEL SECURITY`);
    await queryRunner.query(`
      CREATE POLICY public_shares_tenant_policy ON public_shares
      USING ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
      WITH CHECK ("tenantId" = nullif(current_setting('memoar.tenant_id', true), '')::uuid)
    `);
    await queryRunner.query(`
      CREATE TABLE public_share_slugs (
        "id" uuid PRIMARY KEY,
        "slug" text NOT NULL,
        "tenantId" uuid NOT NULL
      )
    `);
    await queryRunner.query(`CREATE UNIQUE INDEX public_share_slugs_slug_idx ON public_share_slugs ("slug")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE public_share_slugs`);
    await queryRunner.query(`DROP TABLE public_shares`);
  }
}
