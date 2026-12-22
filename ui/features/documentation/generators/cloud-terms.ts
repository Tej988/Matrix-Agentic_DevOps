// Per-cloud terminology lookup. The generators emit markdown that uses
// the right native term for each provider — "Resource Group" on Azure,
// "VPC" on AWS — instead of the generic "VNet" everywhere. Centralised
// here so the six generators stay aligned and we don't end up with
// "Key Vault" in one document and "KMS" in another for the same arch.
//
// GCP is a planned cloud (Stage 8 ships Azure + AWS); we still seed
// the table so when GCP arrives the generators don't need a sweep.
import type { Cloud } from "../../../components/arch-editor/types";

export interface CloudTerminology {
  /** "Azure" / "AWS" / "GCP" — used in titles. */
  displayName: string;
  /** The tenancy boundary above the network. */
  account: string;
  /** Resource grouping primitive above the network. */
  resourceGroup: string;
  /** Network primitive (VNet / VPC). */
  network: string;
  /** Encryption / key store. */
  keyStore: string;
  /** Identity provider. */
  identity: string;
  /** Centralised log + metrics service. */
  monitoring: string;
  /** Stateful firewall at the subnet boundary. */
  subnetFirewall: string;
  /** Default IaC engine for this cloud. */
  defaultIac: string;
  /** Private connectivity construct (Private Endpoint / VPC Endpoint). */
  privateLink: string;
  /** L7 firewall offering — used in security-design. */
  waf: string;
}

export const CLOUD_TERMS: Record<Cloud, CloudTerminology> = {
  azure: {
    displayName: "Azure",
    account: "Subscription",
    resourceGroup: "Resource Group",
    network: "Virtual Network",
    keyStore: "Azure Key Vault",
    identity: "Microsoft Entra ID",
    monitoring: "Azure Monitor / Log Analytics",
    subnetFirewall: "Network Security Group",
    defaultIac: "Terraform (azurerm)",
    privateLink: "Private Endpoint",
    waf: "Azure Front Door / Application Gateway WAF",
  },
  aws: {
    displayName: "AWS",
    account: "Account",
    resourceGroup: "Resource Group / Tag set",
    network: "VPC",
    keyStore: "AWS KMS",
    identity: "AWS IAM",
    monitoring: "Amazon CloudWatch",
    subnetFirewall: "Security Group",
    defaultIac: "Terraform (aws)",
    privateLink: "VPC Endpoint (Interface / Gateway)",
    waf: "AWS WAF (CloudFront / ALB)",
  },
  gcp: {
    displayName: "GCP",
    account: "Project",
    resourceGroup: "Folder",
    network: "VPC Network",
    keyStore: "Cloud KMS",
    identity: "Google Cloud IAM",
    monitoring: "Cloud Logging / Cloud Monitoring",
    subnetFirewall: "VPC Firewall Rule",
    defaultIac: "Terraform (google)",
    privateLink: "Private Service Connect",
    waf: "Cloud Armor",
  },
};

/** Short helper — collects every distinct region used by the arch's
 *  networks. Used by every generator's header. */
export function listRegions(networks: Array<{ region: string }>): string[] {
  return [...new Set(networks.map((n) => n.region).filter(Boolean))];
}
