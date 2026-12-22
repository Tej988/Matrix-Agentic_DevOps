// Service-request store — IT-for-IT use case 2 (AWS Infrastructure
// Request Agent). A service request is a structured "please provision X"
// ask that the Infrastructure Request agent validates, turns into
// Terraform, deploys, and ledgers in the CMDB without a cloud engineer
// in the loop.
//
// Per-project; listener-pattern + localStorage mirror tickets-store.
// State machine:
//   submitted   → user filed the request.
//   policy_check → agent is validating against compliance + budget.
//   approved    → policy passed, awaiting deploy.
//   deploying   → terraform apply in flight.
//   deployed    → resources up, CMDB updated.
//   rejected    → policy violation; reason explains.
//   failed      → deploy crashed; rollback notes.
//
// The matching ticket id (when integrated with ServiceNow / Jira) is
// stored on the request so external systems can be kept in sync.
import { useEffect, useState } from "react";

export type RequestStatus =
  | "submitted" | "policy_check" | "approved" | "deploying"
  | "deployed" | "rejected" | "failed";

export type RequestKind =
  | "ec2" | "rds" | "s3" | "lambda" | "vpc" | "iam-role" | "eks-nodegroup" | "custom";

export interface ServiceRequest {
  id: string;
  projectId: string;
  kind: RequestKind;
  title: string;
  requestedBy: string;
  /** Free-form parameters the user filled in for the request kind.
   *  Example for ec2: { instance_type, ami, region, tags }. */
  parameters: Record<string, string | number | boolean>;
  status: RequestStatus;
  /** Generated Terraform — populated by the Infrastructure Request
   *  agent's policy-pass step. Optional until the agent runs. */
  terraform?: string;
  /** Policy verdict — populated after policy_check. */
  policyVerdict?: { ok: boolean; reasons: string[] };
  /** External ticket id (ServiceNow / Jira) when integrated. */
  externalTicketId?: string;
  history: RequestEvent[];
  createdAt: string;
  updatedAt: string;
}

export interface RequestEvent {
  ts: string;
  actor: string;
  type: "submitted" | "policy" | "status" | "comment" | "deploy";
  detail: string;
}

const LKEY = "matrix.serviceRequests.v1";

type Listener = () => void;
const listeners = new Set<Listener>();
const emit = () => listeners.forEach((l) => l());

function rid(): string {
  return "sr_" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
}

function read(): ServiceRequest[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(LKEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ServiceRequest[]) : [];
  } catch { return []; }
}

function write(items: ServiceRequest[]): void {
  try { localStorage.setItem(LKEY, JSON.stringify(items)); }
  catch (err) { console.error("Failed to persist service requests:", err); return; }
  emit();
}

export interface CreateRequestInput {
  projectId: string;
  kind: RequestKind;
  title: string;
  requestedBy: string;
  parameters: Record<string, string | number | boolean>;
}

export function createRequest(input: CreateRequestInput): ServiceRequest {
  const now = new Date().toISOString();
  const r: ServiceRequest = {
    id: rid(),
    projectId: input.projectId,
    kind: input.kind,
    title: input.title.trim() || `${input.kind.toUpperCase()} request`,
    requestedBy: input.requestedBy,
    parameters: input.parameters,
    status: "submitted",
    history: [{ ts: now, actor: input.requestedBy, type: "submitted", detail: `Filed ${input.kind} request` }],
    createdAt: now,
    updatedAt: now,
  };
  write([r, ...read()]);
  return r;
}

export function updateRequest(id: string, patch: Partial<ServiceRequest>): ServiceRequest | undefined {
  const cur = read();
  const idx = cur.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  cur[idx] = { ...cur[idx], ...patch, updatedAt: new Date().toISOString() };
  write(cur);
  return cur[idx];
}

export function advanceStatus(id: string, status: RequestStatus, actor = "infra-request-agent", note?: string): void {
  const cur = read();
  const idx = cur.findIndex((r) => r.id === id);
  if (idx < 0) return;
  const prev = cur[idx].status;
  if (prev === status) return;
  cur[idx] = {
    ...cur[idx],
    status,
    updatedAt: new Date().toISOString(),
    history: [
      ...cur[idx].history,
      { ts: new Date().toISOString(), actor, type: "status", detail: note ?? `${prev} → ${status}` },
    ],
  };
  write(cur);
}

export function removeRequest(id: string): void {
  write(read().filter((r) => r.id !== id));
}

export function listRequests(projectId: string): ServiceRequest[] {
  return read()
    .filter((r) => r.projectId === projectId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function useServiceRequests(projectId: string | undefined): ServiceRequest[] {
  const [v, setV] = useState<ServiceRequest[]>(() => projectId ? listRequests(projectId) : []);
  useEffect(() => {
    if (!projectId) { setV([]); return; }
    const l = () => setV(listRequests(projectId));
    l();
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, [projectId]);
  return v;
}

// ── Catalog of request kinds — what the user can ask for ──────────
//
// Each entry defines the parameters the request form collects + a
// terraform-template generator for the policy-pass step. The agent
// uses the same templates server-side; replicating them here keeps
// the demo realistic even with the backend offline.
export interface RequestKindMeta {
  kind: RequestKind;
  label: string;
  description: string;
  cloud: "aws" | "azure" | "gcp" | "multi";
  parameters: {
    key: string;
    label: string;
    type: "text" | "number" | "boolean" | "select";
    default?: string | number | boolean;
    options?: string[];
    required?: boolean;
  }[];
}

export const REQUEST_KINDS: RequestKindMeta[] = [
  {
    kind: "ec2", label: "EC2 instance", description: "Linux/Windows VM with optional EBS + tags.", cloud: "aws",
    parameters: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "instance_type", label: "Instance type", type: "select", default: "t3.medium", options: ["t3.small", "t3.medium", "t3.large", "m6i.large", "m6i.xlarge", "c6i.large"] },
      { key: "ami", label: "AMI ID", type: "text", default: "ami-amazon-linux-2023" },
      { key: "region", label: "Region", type: "select", default: "us-east-1", options: ["us-east-1", "us-west-2", "eu-west-1", "ap-south-1"] },
      { key: "tags", label: "Tags (comma-separated key=value)", type: "text", default: "env=dev,team=analytics" },
    ],
  },
  {
    kind: "rds", label: "RDS database", description: "Managed Postgres / MySQL / SQL Server.", cloud: "aws",
    parameters: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "engine", label: "Engine", type: "select", default: "postgres", options: ["postgres", "mysql", "sqlserver"] },
      { key: "instance_class", label: "Instance class", type: "select", default: "db.t3.medium", options: ["db.t3.small", "db.t3.medium", "db.t3.large", "db.r6g.large"] },
      { key: "allocated_storage_gb", label: "Storage (GB)", type: "number", default: 100 },
      { key: "multi_az", label: "Multi-AZ", type: "boolean", default: true },
    ],
  },
  {
    kind: "s3", label: "S3 bucket", description: "Object storage with versioning + encryption defaults.", cloud: "aws",
    parameters: [
      { key: "name", label: "Bucket name", type: "text", required: true },
      { key: "versioning", label: "Versioning", type: "boolean", default: true },
      { key: "encryption", label: "Encryption", type: "select", default: "SSE-KMS", options: ["SSE-S3", "SSE-KMS"] },
      { key: "public_access", label: "Public access", type: "boolean", default: false },
    ],
  },
  {
    kind: "lambda", label: "Lambda function", description: "Event-driven compute with VPC + IAM defaults.", cloud: "aws",
    parameters: [
      { key: "name", label: "Function name", type: "text", required: true },
      { key: "runtime", label: "Runtime", type: "select", default: "python3.12", options: ["python3.12", "python3.11", "nodejs20.x", "java21"] },
      { key: "memory_mb", label: "Memory (MB)", type: "number", default: 512 },
      { key: "timeout_s", label: "Timeout (s)", type: "number", default: 30 },
    ],
  },
  {
    kind: "vpc", label: "VPC", description: "New VPC with public + private subnets across AZs.", cloud: "aws",
    parameters: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "cidr", label: "CIDR", type: "text", default: "10.0.0.0/16" },
      { key: "az_count", label: "AZs", type: "number", default: 2 },
    ],
  },
  {
    kind: "iam-role", label: "IAM role", description: "Service-linked role with policy attachments.", cloud: "aws",
    parameters: [
      { key: "name", label: "Role name", type: "text", required: true },
      { key: "trust_service", label: "Trusted service", type: "select", default: "ec2", options: ["ec2", "lambda", "ecs", "rds"] },
      { key: "policies", label: "Managed policies (comma-separated)", type: "text", default: "AmazonS3ReadOnlyAccess" },
    ],
  },
  {
    kind: "eks-nodegroup", label: "EKS node group", description: "Add a node group to an existing cluster.", cloud: "aws",
    parameters: [
      { key: "cluster_name", label: "Cluster name", type: "text", required: true },
      { key: "name", label: "Node group name", type: "text", required: true },
      { key: "instance_type", label: "Instance type", type: "select", default: "m6i.large", options: ["t3.large", "m6i.large", "m6i.xlarge", "c6i.large"] },
      { key: "desired_size", label: "Desired size", type: "number", default: 3 },
      { key: "max_size", label: "Max size", type: "number", default: 6 },
    ],
  },
];

export const REQUEST_STATUS_META: Record<RequestStatus, { label: string; tone: string; bg: string }> = {
  submitted:    { label: "Submitted",    tone: "text-muted-foreground", bg: "bg-secondary border-border" },
  policy_check: { label: "Policy check", tone: "text-status-info",      bg: "bg-status-info/10 border-status-info/40" },
  approved:     { label: "Approved",     tone: "text-status-purple",    bg: "bg-status-purple/10 border-status-purple/40" },
  deploying:    { label: "Deploying",    tone: "text-status-warning",   bg: "bg-status-warning/10 border-status-warning/40" },
  deployed:     { label: "Deployed",     tone: "text-status-pass",      bg: "bg-status-pass/10 border-status-pass/40" },
  rejected:     { label: "Rejected",     tone: "text-status-fail",      bg: "bg-status-fail/10 border-status-fail/40" },
  failed:       { label: "Failed",       tone: "text-status-fail",      bg: "bg-status-fail/10 border-status-fail/40" },
};

// ── Frontend-only Terraform template generator ────────────────────
//
// Each request kind maps to a small HCL template. The
// Infrastructure-Request agent will surface this at policy-pass time
// so the requester sees exactly what will be provisioned. Real
// backend agents produce richer HCL — this is the demo path.
export function generateTerraform(req: Pick<ServiceRequest, "kind" | "parameters">): string {
  const p = req.parameters;
  switch (req.kind) {
    case "ec2":
      return [
        `resource "aws_instance" "${slug(p.name)}" {`,
        `  ami           = "${p.ami}"`,
        `  instance_type = "${p.instance_type}"`,
        `  tags = {`,
        ...String(p.tags ?? "").split(",").filter(Boolean).map((kv) => {
          const [k, v] = kv.split("=");
          return `    ${k?.trim()} = "${v?.trim() ?? ""}"`;
        }),
        `  }`,
        `}`,
      ].join("\n");
    case "rds":
      return [
        `resource "aws_db_instance" "${slug(p.name)}" {`,
        `  identifier        = "${p.name}"`,
        `  engine            = "${p.engine}"`,
        `  instance_class    = "${p.instance_class}"`,
        `  allocated_storage = ${p.allocated_storage_gb}`,
        `  multi_az          = ${p.multi_az ? "true" : "false"}`,
        `  storage_encrypted = true`,
        `  skip_final_snapshot = true   # dev default — change in prod`,
        `}`,
      ].join("\n");
    case "s3":
      return [
        `resource "aws_s3_bucket" "${slug(p.name)}" {`,
        `  bucket = "${p.name}"`,
        `}`,
        `resource "aws_s3_bucket_versioning" "${slug(p.name)}" {`,
        `  bucket = aws_s3_bucket.${slug(p.name)}.id`,
        `  versioning_configuration { status = "${p.versioning ? "Enabled" : "Suspended"}" }`,
        `}`,
        `resource "aws_s3_bucket_server_side_encryption_configuration" "${slug(p.name)}" {`,
        `  bucket = aws_s3_bucket.${slug(p.name)}.id`,
        `  rule {`,
        `    apply_server_side_encryption_by_default {`,
        `      sse_algorithm = "${p.encryption === "SSE-KMS" ? "aws:kms" : "AES256"}"`,
        `    }`,
        `  }`,
        `}`,
        ...(p.public_access ? [] : [
          `resource "aws_s3_bucket_public_access_block" "${slug(p.name)}" {`,
          `  bucket                  = aws_s3_bucket.${slug(p.name)}.id`,
          `  block_public_acls       = true`,
          `  block_public_policy     = true`,
          `  ignore_public_acls      = true`,
          `  restrict_public_buckets = true`,
          `}`,
        ]),
      ].join("\n");
    case "lambda":
      return [
        `resource "aws_lambda_function" "${slug(p.name)}" {`,
        `  function_name = "${p.name}"`,
        `  runtime       = "${p.runtime}"`,
        `  memory_size   = ${p.memory_mb}`,
        `  timeout       = ${p.timeout_s}`,
        `  role          = aws_iam_role.${slug(p.name)}_role.arn`,
        `  handler       = "index.handler"`,
        `  filename      = "function.zip"   # set by your build pipeline`,
        `}`,
      ].join("\n");
    case "vpc":
      return [
        `module "${slug(p.name)}" {`,
        `  source = "terraform-aws-modules/vpc/aws"`,
        `  name   = "${p.name}"`,
        `  cidr   = "${p.cidr}"`,
        `  azs    = slice(data.aws_availability_zones.available.names, 0, ${p.az_count})`,
        `  public_subnets  = [for i in range(${p.az_count}) : cidrsubnet("${p.cidr}", 8, i)]`,
        `  private_subnets = [for i in range(${p.az_count}) : cidrsubnet("${p.cidr}", 8, i + 10)]`,
        `}`,
      ].join("\n");
    case "iam-role":
      return [
        `resource "aws_iam_role" "${slug(p.name)}" {`,
        `  name = "${p.name}"`,
        `  assume_role_policy = jsonencode({`,
        `    Version = "2012-10-17"`,
        `    Statement = [{`,
        `      Effect = "Allow"`,
        `      Principal = { Service = "${p.trust_service}.amazonaws.com" }`,
        `      Action = "sts:AssumeRole"`,
        `    }]`,
        `  })`,
        `}`,
        ...String(p.policies ?? "").split(",").filter(Boolean).map((policy, i) => [
          `resource "aws_iam_role_policy_attachment" "${slug(p.name)}_p${i}" {`,
          `  role       = aws_iam_role.${slug(p.name)}.name`,
          `  policy_arn = "arn:aws:iam::aws:policy/${policy.trim()}"`,
          `}`,
        ].join("\n")),
      ].join("\n");
    case "eks-nodegroup":
      return [
        `resource "aws_eks_node_group" "${slug(p.name)}" {`,
        `  cluster_name    = "${p.cluster_name}"`,
        `  node_group_name = "${p.name}"`,
        `  node_role_arn   = aws_iam_role.${slug(p.name)}_role.arn`,
        `  subnet_ids      = module.vpc.private_subnets`,
        `  instance_types  = ["${p.instance_type}"]`,
        `  scaling_config {`,
        `    desired_size = ${p.desired_size}`,
        `    max_size     = ${p.max_size}`,
        `    min_size     = 1`,
        `  }`,
        `}`,
      ].join("\n");
    default:
      return `# Custom request — Terraform template not yet defined for kind '${req.kind}'.`;
  }
}

function slug(v: string | number | boolean | undefined): string {
  return String(v ?? "resource").toLowerCase().replace(/[^a-z0-9_]/g, "_");
}

/** Pure-frontend policy-pass — heuristic checks matching a real
 *  OPA / Sentinel review at first-cut quality. */
export function runPolicyCheck(req: ServiceRequest): { ok: boolean; reasons: string[] } {
  const p = req.parameters;
  const reasons: string[] = [];
  if (req.kind === "s3" && p.public_access) {
    reasons.push("Public S3 bucket — violates compliance baseline (no public buckets in this org).");
  }
  if (req.kind === "rds" && !p.multi_az) {
    reasons.push("Multi-AZ disabled — production RDS instances must run Multi-AZ.");
  }
  if (req.kind === "ec2" && /\bprod\b/i.test(String(p.tags ?? "")) && /^t3\.(small|medium)$/.test(String(p.instance_type ?? ""))) {
    reasons.push("Production EC2 below the m6i minimum — pick a larger instance class.");
  }
  return { ok: reasons.length === 0, reasons };
}
