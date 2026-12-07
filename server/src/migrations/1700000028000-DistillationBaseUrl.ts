import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Where an account's distillation requests go.
 *
 * Distillation had one provider at one address. It now has several that
 * speak the OpenAI shape, Gemini and local runners such as Ollama, and those
 * need an address. Null means the chosen provider's preset address, so every
 * existing row keeps doing what it did.
 */
export class DistillationBaseUrl1700000028000 implements MigrationInterface {
  name = "DistillationBaseUrl1700000028000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE account_settings ADD COLUMN "distillationBaseUrl" text`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE account_settings DROP COLUMN "distillationBaseUrl"`);
  }
}
