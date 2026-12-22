// Private-endpoint HCL emission — the missing DNS trio.
//
// When the canvas flags a service with `private_endpoint: true`, older
// versions of Matrix set `public_network_access_enabled = false` on the
// resource and stopped there. That leaves you with an unreachable
// resource: pods resolve the service FQDN to a PUBLIC IP (because the
// private DNS zone doesn't exist), then get refused by the disabled
// public endpoint.
//
// This module emits the full three-resource pattern each Azure PE needs:
//
//   1. `azurerm_private_endpoint` — the NIC in your subnet with a
//      private IP. Its `private_dns_zone_group` block auto-creates the
//      A record inside the zone.
//   2. `azurerm_private_dns_zone` — service-specific name (fixed by
//      Azure, see PE_SPEC below). You never pick this name.
//   3. `azurerm_private_dns_zone_virtual_network_link` — makes the
//      zone answer queries from clients inside the VNet.
//
// Without all three, DNS resolves to the PUBLIC address and traffic
// fails at TCP handshake (public endpoint refused). With all three,
// the same FQDN answers differently depending on which resolver asks —
// the whole point of Private Link.

/** Azure-fixed subresource name + private-DNS-zone name for each
 *  tfType we support on the canvas. This table is derived from the
 *  Microsoft docs (search "azure private link dns zone names"). Names
 *  are hardcoded by the platform — you cannot rename them.
 *
 *  Adding a new resource: look up the row on the Microsoft page,
 *  copy both fields verbatim. Don't guess. */
export interface PeSpec {
  /** Value that lands in `private_service_connection.subresource_names`.
   *  Azure rejects anything not on the fixed allow-list for the
   *  target resource type. */
  subresource: string;
  /** Zone name — Azure requires this exact string; regional variants
   *  (e.g. Postgres flex per-region zones) noted per-entry. */
  dnsZone: string;
  /** Human-readable label — surfaces in the generated HCL comment so
   *  the operator sees which flavour was picked. */
  label: string;
}

export const PE_SPEC: Record<string, PeSpec> = {
  azurerm_key_vault: {
    subresource: "vault",
    dnsZone: "privatelink.vaultcore.azure.net",
    label: "Key Vault",
  },
  azurerm_storage_account: {
    // Storage supports blob / file / queue / table / web / dfs — we
    // default to `blob` since it's the 90% case. If the canvas ever
    // grows explicit sub-service flags (is_blob/is_file), fan out
    // additional PEs here.
    subresource: "blob",
    dnsZone: "privatelink.blob.core.windows.net",
    label: "Storage Account (blob subresource)",
  },
  azurerm_container_registry: {
    subresource: "registry",
    dnsZone: "privatelink.azurecr.io",
    label: "Container Registry",
  },
  azurerm_postgresql_flexible_server: {
    // Postgres Flexible Server uses a DIFFERENT PE model — it's
    // typically VNet-injected via `delegated_subnet_id`, not a PE.
    // Emitting a PE here as a fallback for the "hybrid access" case.
    subresource: "postgresqlServer",
    dnsZone: "privatelink.postgres.database.azure.com",
    label: "Postgres Flexible Server",
  },
  azurerm_mssql_database: {
    subresource: "sqlServer",
    dnsZone: "privatelink.database.windows.net",
    label: "SQL Database",
  },
  azurerm_cosmosdb_account: {
    // Cosmos supports Sql / MongoDB / Cassandra / Gremlin / Table
    // subresources. Default `Sql`. When the account is a different
    // API kind, the operator can hand-edit the subresource line
    // (or we'll parameterise once the canvas surfaces the API kind).
    subresource: "Sql",
    dnsZone: "privatelink.documents.azure.com",
    label: "Cosmos DB (SQL API)",
  },
  azurerm_redis_cache: {
    subresource: "redisCache",
    dnsZone: "privatelink.redis.cache.windows.net",
    label: "Redis Cache",
  },
  azurerm_cognitive_account: {
    // Cognitive covers both classic Cognitive Services (many kinds)
    // and Azure OpenAI. The zone for OpenAI is `openai`, not
    // `cognitiveservices`. We default to OpenAI since it's the most
    // common canvas placement; adjust if you spot a Speech / Vision
    // etc. account.
    subresource: "account",
    dnsZone: "privatelink.openai.azure.com",
    label: "Cognitive Services (OpenAI)",
  },
  azurerm_ai_services: {
    subresource: "account",
    dnsZone: "privatelink.cognitiveservices.azure.com",
    label: "Azure AI Services",
  },
  azurerm_search_service: {
    subresource: "searchService",
    dnsZone: "privatelink.search.windows.net",
    label: "AI Search",
  },
  azurerm_servicebus_namespace: {
    subresource: "namespace",
    dnsZone: "privatelink.servicebus.windows.net",
    label: "Service Bus",
  },
  azurerm_linux_web_app: {
    subresource: "sites",
    dnsZone: "privatelink.azurewebsites.net",
    label: "Linux Web App",
  },
  azurerm_linux_function_app: {
    subresource: "sites",
    dnsZone: "privatelink.azurewebsites.net",
    label: "Linux Function App",
  },
  azurerm_databricks_workspace: {
    // Databricks has two PE subresources: `databricks_ui_api` (control
    // plane) and `browser_authentication` (SSO). Default the ui_api
    // one; the operator can add the second by hand if SSO scenarios
    // demand it.
    subresource: "databricks_ui_api",
    dnsZone: "privatelink.azuredatabricks.net",
    label: "Databricks Workspace",
  },
  azurerm_data_factory: {
    subresource: "dataFactory",
    dnsZone: "privatelink.datafactory.azure.net",
    label: "Data Factory",
  },
  azurerm_purview_account: {
    subresource: "account",
    dnsZone: "privatelink.purview.azure.com",
    label: "Purview",
  },
  azurerm_synapse_workspace: {
    // Synapse supports Sql / SqlOnDemand / Dev subresources. Sql is
    // the dedicated pool endpoint (most common).
    subresource: "Sql",
    dnsZone: "privatelink.sql.azuresynapse.net",
    label: "Synapse (SQL endpoint)",
  },
};

/** Inputs the caller collects once per service and passes here. */
export interface EmitPeContext {
  /** Terraform local resource name for the target service, e.g. "matrix_kv". */
  resourceName: string;
  /** TF resource type of the target, e.g. "azurerm_key_vault". Used
   *  both to look up the PE_SPEC row and to build the `.id` reference. */
  tfType: string;
  /** HCL expression for the subnet id where the PE's NIC will land. */
  subnetIdExpr: string;
  /** HCL expression for the vnet id (needed by the DNS zone VNet link). */
  vnetIdExpr: string;
  /** HCL expression for the resource-group name (bareword string, not id). */
  rgNameExpr: string;
  /** HCL expression for the location (region). */
  locationExpr: string;
}

/** Returns the HCL for the PE + DNS zone + VNet link trio, or `null`
 *  when we don't know the subresource / zone for this tfType.
 *  Callers should either skip PE emission (safer) or fall back to
 *  the old behaviour (public disabled but no PE) with a warning
 *  comment. This helper never throws. */
export function emitAzurePrivateEndpoint(ctx: EmitPeContext): string | null {
  const spec = PE_SPEC[ctx.tfType];
  if (!spec) return null;

  const peName = `pe_${ctx.resourceName}`;
  const zoneName = `pdz_${ctx.resourceName}`;
  const linkName = `pdz_link_${ctx.resourceName}`;
  const targetIdExpr = `${ctx.tfType}.${ctx.resourceName}.id`;

  return [
    `# ── Private endpoint · ${spec.label} (${ctx.resourceName}) ─`,
    `# DNS story: the FQDN keeps resolving publicly on the internet;`,
    `# INSIDE this VNet the zone below shadows the CNAME so clients`,
    `# reach the PE's private IP instead. Both zone + VNet link are`,
    `# mandatory — miss either one and DNS falls back to the public`,
    `# IP, which is blocked because public_network_access_enabled = false.`,
    `resource "azurerm_private_dns_zone" "${zoneName}" {`,
    `  name                = "${spec.dnsZone}"`,
    `  resource_group_name = ${ctx.rgNameExpr}`,
    `}`,
    ``,
    `resource "azurerm_private_dns_zone_virtual_network_link" "${linkName}" {`,
    `  name                  = "link-${ctx.resourceName}"`,
    `  resource_group_name   = ${ctx.rgNameExpr}`,
    `  private_dns_zone_name = azurerm_private_dns_zone.${zoneName}.name`,
    `  virtual_network_id    = ${ctx.vnetIdExpr}`,
    `}`,
    ``,
    `resource "azurerm_private_endpoint" "${peName}" {`,
    `  name                = "pe-${ctx.resourceName}"`,
    `  location            = ${ctx.locationExpr}`,
    `  resource_group_name = ${ctx.rgNameExpr}`,
    `  subnet_id           = ${ctx.subnetIdExpr}`,
    ``,
    `  private_service_connection {`,
    `    name                           = "psc-${ctx.resourceName}"`,
    `    private_connection_resource_id = ${targetIdExpr}`,
    `    is_manual_connection           = false`,
    `    subresource_names              = ["${spec.subresource}"]`,
    `  }`,
    ``,
    `  # This block is what writes the A record into the zone above —`,
    `  # you never author the record by hand.`,
    `  private_dns_zone_group {`,
    `    name                 = "default"`,
    `    private_dns_zone_ids = [azurerm_private_dns_zone.${zoneName}.id]`,
    `  }`,
    `}`,
  ].join("\n");
}

/** Fallback comment when we don't have a PE_SPEC row for a tfType.
 *  Better than silence — the generated HCL calls out that the
 *  private_endpoint flag needs a hand-authored trio. */
export function unsupportedPrivateEndpointNote(tfType: string, resourceName: string): string {
  return [
    `# ⚠ private_endpoint = true on ${resourceName} (${tfType}) — Matrix`,
    `#   doesn't have a private-DNS-zone mapping for this resource yet.`,
    `#   You'll need to hand-author the private_endpoint + private_dns_zone`,
    `#   + private_dns_zone_virtual_network_link trio. See PE_SPEC in`,
    `#   ui/features/architecture-studio/private-endpoints.ts to contribute a row.`,
  ].join("\n");
}
