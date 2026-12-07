import { DataSource, In } from "typeorm";

import { OAuthClientEntity, type OAuthClientAuthMethod } from "../entities.js";

/** A registered client. Mirrors `oauth_clients`. */
export interface OAuthClient {
  id: string;
  clientId: string;
  clientSecretHash: string | null;
  clientName: string;
  clientUri: string | null;
  redirectUris: string[];
  tokenEndpointAuthMethod: OAuthClientAuthMethod;
  grantTypes: string[];
  scope: string;
  createdAt: Date;
}

export const OAUTH_CLIENT_STORE = Symbol("OAUTH_CLIENT_STORE");

export interface OAuthClientStore {
  insert(client: OAuthClient): Promise<void>;
  findByClientId(clientId: string): Promise<OAuthClient | null>;
  findByIds(ids: readonly string[]): Promise<OAuthClient[]>;
}

/** Used when there is no database: development, and the HTTP test suite. */
export class MemoryOAuthClientStore implements OAuthClientStore {
  private readonly rows = new Map<string, OAuthClient>();

  insert(client: OAuthClient): Promise<void> {
    this.rows.set(client.id, { ...client });
    return Promise.resolve();
  }

  findByClientId(clientId: string): Promise<OAuthClient | null> {
    const row = [...this.rows.values()].find((candidate) => candidate.clientId === clientId);
    return Promise.resolve(row ? { ...row } : null);
  }

  findByIds(ids: readonly string[]): Promise<OAuthClient[]> {
    return Promise.resolve(ids.flatMap((id) => {
      const row = this.rows.get(id);
      return row ? [{ ...row }] : [];
    }));
  }
}

export class PostgresOAuthClientStore implements OAuthClientStore {
  constructor(private readonly dataSource: DataSource) {}

  async insert(client: OAuthClient): Promise<void> {
    await this.dataSource.getRepository(OAuthClientEntity).insert(client);
  }

  findByClientId(clientId: string): Promise<OAuthClient | null> {
    return this.dataSource.getRepository(OAuthClientEntity).findOneBy({ clientId });
  }

  async findByIds(ids: readonly string[]): Promise<OAuthClient[]> {
    if (ids.length === 0) return [];
    return this.dataSource.getRepository(OAuthClientEntity).findBy({ id: In([...ids]) });
  }
}
