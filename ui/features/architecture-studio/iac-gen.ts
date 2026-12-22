// One-way IaC generator: NetworkArchitecture → an infrastructure-as-code FILE
// BUNDLE in the project's chosen target. Terraform emits a best-practice modular
// project (multiple files + a network module + remote state); ARM/CloudFormation/
// Deployment Manager emit their native template(s). (Template→canvas round-trip
// is deferred per the plan.)
import type { Cloud, NetworkArchitecture, ServiceKind } from "../../components/arch-editor/types";
import { lookupStencil } from "../../components/arch-editor/stencil-catalog";
import type { IacFormat } from "../../lib/projects";
import type { EnvId } from "./environments";
import { generateTerraformFiles } from "./terraform-gen";

export interface IacFile { path: string; content: string; language: string }
export interface IacBundle { files: IacFile[]; primary: string }

export function generateIacBundle(arch: NetworkArchitecture, cloud: Cloud, env: EnvId, format: IacFormat): IacBundle {
  switch (format) {
    case "arm": return {
      files: [
        { path: "azuredeploy.json", content: generateArm(arch, env), language: "json" },
        { path: "azuredeploy.parameters.json", content: generateArmParams(arch, env), language: "json" },
      ],
      primary: "azuredeploy.json",
    };
    case "cloudformation": return {
      files: [{ path: "template.yaml", content: generateCloudFormation(arch, env), language: "yaml" }],
      primary: "template.yaml",
    };
    case "deployment-manager": return {
      files: [{ path: "config.yaml", content: generateDeploymentManager(arch, env), language: "yaml" }],
      primary: "config.yaml",
    };
    case "terraform":
    default: return {
      files: generateTerraformFiles(arch, cloud, env).map((f) => ({
        ...f, language: f.path.endsWith(".md") ? "markdown" : "hcl",
      })),
      primary: "main.tf",
    };
  }
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9]+/g, "").replace(/^[0-9]+/, "") || "Resource";
}
function kindLabel(k: ServiceKind): string { return k; }

// ── Azure Resource Manager (ARM) ───────────────────────────────────────────
const ARM_TYPE: Record<string, { type: string; api: string }> = {
  aks:                 { type: "Microsoft.ContainerService/managedClusters", api: "2024-02-01" },
  app_service:         { type: "Microsoft.Web/sites", api: "2023-12-01" },
  sql_database:        { type: "Microsoft.Sql/servers/databases", api: "2023-08-01" },
  storage_account:     { type: "Microsoft.Storage/storageAccounts", api: "2023-05-01" },
  adls_gen2:           { type: "Microsoft.Storage/storageAccounts", api: "2023-05-01" },
  redis:               { type: "Microsoft.Cache/redis", api: "2024-03-01" },
  key_vault:           { type: "Microsoft.KeyVault/vaults", api: "2023-07-01" },
  azure_firewall:      { type: "Microsoft.Network/azureFirewalls", api: "2023-11-01" },
  application_gateway: { type: "Microsoft.Network/applicationGateways", api: "2023-11-01" },
  databricks:          { type: "Microsoft.Databricks/workspaces", api: "2024-05-01" },
  data_factory:        { type: "Microsoft.DataFactory/factories", api: "2018-06-01" },
  azure_openai:        { type: "Microsoft.CognitiveServices/accounts", api: "2024-10-01" },
  log_analytics:       { type: "Microsoft.OperationalInsights/workspaces", api: "2023-09-01" },
  vpn_gateway:         { type: "Microsoft.Network/virtualNetworkGateways", api: "2023-11-01" },
};

function generateArm(arch: NetworkArchitecture, env: EnvId): string {
  const resources: unknown[] = [];
  for (const vnet of arch.vnets) {
    resources.push({
      type: "Microsoft.Network/virtualNetworks",
      apiVersion: "2023-11-01",
      name: vnet.name,
      location: "[parameters('location')]",
      tags: { environment: "[parameters('environment')]" },
      properties: {
        addressSpace: { addressPrefixes: [vnet.cidr] },
        subnets: vnet.subnets.map((s) => ({ name: s.name, properties: { addressPrefix: s.cidr } })),
      },
    });
    for (const subnet of vnet.subnets) {
      for (const svc of subnet.services) {
        const entry = lookupStencil(svc.name);
        const arm = entry && ARM_TYPE[entry.key];
        if (!arm) { resources.push({ comment: `TODO: map ${kindLabel(svc.kind)} "${svc.name}"` }); continue; }
        resources.push({
          type: arm.type, apiVersion: arm.api, name: safeName(svc.name), location: "[parameters('location')]",
          tags: { environment: "[parameters('environment')]", tier: subnet.purpose },
          ...(svc.private_endpoint ? { properties: { publicNetworkAccess: "Disabled" } } : {}),
        });
      }
    }
  }
  const template = {
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
    contentVersion: "1.0.0.0",
    metadata: { _generator: "Matrix Architecture Studio", environment: env },
    parameters: {
      location: { type: "string", defaultValue: arch.vnets[0]?.region ?? "eastus" },
      environment: { type: "string", defaultValue: env },
    },
    variables: {},
    resources,
    outputs: {},
  };
  return `// azuredeploy.json — Matrix Architecture Studio (AZURE · ${env})\n` + JSON.stringify(template, null, 2);
}

function generateArmParams(arch: NetworkArchitecture, env: EnvId): string {
  const params = {
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
    contentVersion: "1.0.0.0",
    parameters: {
      location: { value: arch.vnets[0]?.region ?? "eastus" },
      environment: { value: env },
    },
  };
  return JSON.stringify(params, null, 2);
}

// ── AWS CloudFormation ─────────────────────────────────────────────────────
const CFN_TYPE: Record<string, string> = {
  eks: "AWS::EKS::Cluster", ec2: "AWS::EC2::Instance", rds: "AWS::RDS::DBInstance",
  s3: "AWS::S3::Bucket", elasticache: "AWS::ElastiCache::CacheCluster",
  redshift: "AWS::Redshift::Cluster", alb: "AWS::ElasticLoadBalancingV2::LoadBalancer",
  waf: "AWS::WAFv2::WebACL", kms: "AWS::KMS::Key", cloudwatch: "AWS::Logs::LogGroup",
  bedrock: "AWS::Logs::LogGroup",
};

function generateCloudFormation(arch: NetworkArchitecture, env: EnvId): string {
  const L: string[] = [];
  L.push(`# template.yaml — Matrix Architecture Studio (AWS · ${env})`);
  L.push(`AWSTemplateFormatVersion: "2010-09-09"`);
  L.push(`Description: "Matrix Architecture Studio export — ${arch.topology_pattern}"`);
  L.push(`Parameters:`);
  L.push(`  Environment:`);
  L.push(`    Type: String`);
  L.push(`    Default: "${env}"`);
  L.push(`Resources:`);
  for (const vnet of arch.vnets) {
    const vn = safeName(vnet.name);
    L.push(`  ${vn}:`);
    L.push(`    Type: AWS::EC2::VPC`);
    L.push(`    Properties:`);
    L.push(`      CidrBlock: "${vnet.cidr}"`);
    L.push(`      Tags:`);
    L.push(`        - Key: environment`);
    L.push(`          Value: !Ref Environment`);
    for (const subnet of vnet.subnets) {
      const sn = `${vn}${safeName(subnet.name)}`;
      L.push(`  ${sn}:`);
      L.push(`    Type: AWS::EC2::Subnet`);
      L.push(`    Properties:`);
      L.push(`      VpcId: !Ref ${vn}`);
      L.push(`      CidrBlock: "${subnet.cidr}"`);
      L.push(`      Tags:`);
      L.push(`        - Key: purpose`);
      L.push(`          Value: "${subnet.purpose}"`);
      for (const svc of subnet.services) {
        const entry = lookupStencil(svc.name);
        const ctype = entry && CFN_TYPE[entry.key];
        if (!ctype) { L.push(`  # TODO: map ${kindLabel(svc.kind)} "${svc.name}"`); continue; }
        L.push(`  ${safeName(svc.name)}:`);
        L.push(`    Type: ${ctype}`);
        L.push(`    Properties:`);
        L.push(`      Tags:`);
        L.push(`        - Key: environment`);
        L.push(`          Value: !Ref Environment`);
        L.push(`        - Key: tier`);
        L.push(`          Value: "${subnet.purpose}"`);
        if (svc.private_endpoint) L.push(`    # private endpoint / no public access`);
      }
    }
  }
  return L.join("\n");
}

// ── GCP Deployment Manager ─────────────────────────────────────────────────
const DM_TYPE: Record<string, string> = {
  gke: "container.v1.cluster", cloud_run: "run.v1.service", cloud_sql: "sqladmin.v1beta4.instance",
  cloud_storage: "storage.v1.bucket", bigquery: "bigquery.v2.dataset", memorystore: "redis.v1.instance",
  cloud_kms: "cloudkms.v1.cryptoKey", cloud_monitoring: "monitoring.v3.dashboard",
  vertex_ai: "aiplatform.v1.endpoint", cloud_load_balancing: "compute.v1.globalForwardingRule",
};

function generateDeploymentManager(arch: NetworkArchitecture, env: EnvId): string {
  const L: string[] = [];
  L.push(`# config.yaml — Matrix Architecture Studio (GCP · ${env})`);
  L.push(`resources:`);
  for (const vnet of arch.vnets) {
    const vn = safeName(vnet.name).toLowerCase();
    L.push(`  - name: ${vn}`);
    L.push(`    type: compute.v1.network`);
    L.push(`    properties:`);
    L.push(`      autoCreateSubnetworks: false`);
    for (const subnet of vnet.subnets) {
      const sn = `${vn}-${safeName(subnet.name).toLowerCase()}`;
      L.push(`  - name: ${sn}`);
      L.push(`    type: compute.v1.subnetwork`);
      L.push(`    properties:`);
      L.push(`      network: $(ref.${vn}.selfLink)`);
      L.push(`      region: ${vnet.region || "us-central1"}`);
      L.push(`      ipCidrRange: "${subnet.cidr}"`);
      for (const svc of subnet.services) {
        const entry = lookupStencil(svc.name);
        const dtype = entry && DM_TYPE[entry.key];
        if (!dtype) { L.push(`  # TODO: map ${kindLabel(svc.kind)} "${svc.name}"`); continue; }
        L.push(`  - name: ${safeName(svc.name).toLowerCase()}`);
        L.push(`    type: ${dtype}`);
        L.push(`    properties:`);
        L.push(`      labels:`);
        L.push(`        environment: "${env.toLowerCase()}"`);
        L.push(`        tier: "${subnet.purpose}"`);
        if (svc.private_endpoint) L.push(`    # private service connect enabled`);
      }
    }
  }
  return L.join("\n");
}
