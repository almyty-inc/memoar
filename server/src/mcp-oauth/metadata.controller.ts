import { Controller, Get, Header, RequestMethod } from "@nestjs/common";

import { Public } from "../auth/decorators.js";
import { authorizationServerMetadata, protectedResourceMetadata } from "./resources.js";

/**
 * The discovery documents, served at the origin root where MCP clients look
 * for them, outside the /v1 prefix. `main.ts` excludes these paths from it.
 */
export const WELL_KNOWN_ROUTES = [
  ".well-known/oauth-protected-resource",
  ".well-known/oauth-protected-resource/mcp",
  ".well-known/oauth-protected-resource/v1/mcp",
  ".well-known/oauth-authorization-server",
].map((path) => ({ path, method: RequestMethod.GET }));

/**
 * Protected Resource Metadata (RFC 9728) and Authorization Server Metadata
 * (RFC 8414) for the remote MCP endpoint.
 *
 * A client that is refused at /v1/mcp follows the WWW-Authenticate header to
 * the path-specific document, reads which authorization server to use, and
 * reads that server's endpoints from the second document. The root document
 * describes /v1/mcp, the documented address.
 */
@Controller(".well-known")
@Public()
export class OAuthMetadataController {
  @Get("oauth-protected-resource")
  @Header("Cache-Control", "public, max-age=3600")
  resource(): Record<string, unknown> {
    return protectedResourceMetadata("/v1/mcp");
  }

  @Get("oauth-protected-resource/mcp")
  @Header("Cache-Control", "public, max-age=3600")
  rootResource(): Record<string, unknown> {
    return protectedResourceMetadata("/mcp");
  }

  @Get("oauth-protected-resource/v1/mcp")
  @Header("Cache-Control", "public, max-age=3600")
  versionedResource(): Record<string, unknown> {
    return protectedResourceMetadata("/v1/mcp");
  }

  @Get("oauth-authorization-server")
  @Header("Cache-Control", "public, max-age=3600")
  authorizationServer(): Record<string, unknown> {
    return authorizationServerMetadata();
  }
}
