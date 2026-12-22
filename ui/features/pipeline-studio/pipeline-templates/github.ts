import type { Cloud } from "../../../components/arch-editor/types";
import {
  cloudCmds, ENVS, HEADER, MANUAL_GATE, PLAN_GATE_BLOCK, rollbackBody,
  type Env,
} from "./shared";

function authStep(cloud: Cloud): string[] {
  if (cloud === "aws") {
    return [
      "      - name: Configure AWS credentials (OIDC)",
      "        uses: aws-actions/configure-aws-credentials@v4",
      "        with:",
      "          role-to-assume: ${{ secrets.AWS_ROLE_TO_ASSUME }}",
      "          aws-region: ${{ secrets.AWS_REGION }}",
    ];
  }
  return [
    "      - name: Azure login (OIDC)",
    "        uses: azure/login@v2",
    "        with:",
    "          client-id: ${{ secrets.AZURE_CLIENT_ID }}",
    "          tenant-id: ${{ secrets.AZURE_TENANT_ID }}",
    "          subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}",
  ];
}

function deployJob(env: Env, cloud: Cloud, c = cloudCmds(cloud)): string[] {
  const needs = env === "dev" ? "[ plan ]" : `[ deploy-${prevEnv(env)} ]`;
  // GitHub's `environment:` key triggers the required-reviewer protection
  // when the env is configured in repo settings. Auto-promote stages
  // omit any extra approval step; manual stages let GitHub block.
  const approvalNote = MANUAL_GATE[env]
    ? `    # Required reviewers for env '${env}' are configured in repo Settings -> Environments`
    : `    # Auto-promote: no required reviewer for env '${env}'`;
  return [
    `  deploy-${env}:`,
    `    name: deploy-${env}`,
    `    needs: ${needs}`,
    `    if: needs.${env === "dev" ? "plan" : `deploy-${prevEnv(env)}`}.result == 'success'`,
    `    runs-on: ubuntu-latest`,
    `    environment: ${env}`,
    approvalNote,
    `    steps:`,
    `      - uses: actions/checkout@v4`,
    `      - uses: hashicorp/setup-terraform@v3`,
    `      - name: ${c.authLabel}`,
    ...authStep(cloud).slice(1),
    `      - name: terraform init`,
    `        run: terraform -chdir=infra init -input=false`,
    `      - name: Re-plan against ${env}`,
    `        env:`,
    `          TF_VAR_environment: ${env}`,
    `        run: |`,
    `          ${PLAN_GATE_BLOCK}`,
    `      - name: terraform apply (${env})`,
    `        id: apply`,
    `        env:`,
    `          TF_VAR_environment: ${env}`,
    `        run: terraform -chdir=infra apply -input=false -auto-approve tfplan`,
    `      - name: Post-deploy compliance (${c.upper})`,
    `        if: steps.apply.outcome == 'success'`,
    `        run: |`,
    `          ${c.postDeployCmd}`,
    `      - name: Rollback on failure (${env})`,
    `        if: failure() && steps.apply.outcome == 'failure'`,
    `        run: |`,
    `          ${rollbackBody(env)}`,
  ];
}

function prevEnv(env: Env): Env {
  const i = ENVS.indexOf(env);
  return ENVS[i - 1] ?? "dev";
}

export function emitYaml(cloud: Cloud): string {
  const c = cloudCmds(cloud);
  const lines: string[] = [
    HEADER,
    "",
    "name: matrix-stage6-cicd",
    "on:",
    "  push: { branches: [main] }",
    "  pull_request: {}",
    "  workflow_dispatch: {}",
    "permissions:",
    "  id-token: write",
    "  contents: read",
    "  pull-requests: write",
    "jobs:",
    "  validate-iac:",
    "    name: validate-iac",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: hashicorp/setup-terraform@v3",
    "      - name: terraform fmt + validate",
    "        run: |",
    "          terraform -chdir=infra fmt -check -recursive",
    "          terraform -chdir=infra init -backend=false",
    "          terraform -chdir=infra validate",
    "      - name: tflint",
    "        uses: terraform-linters/setup-tflint@v4",
    "      - run: tflint --chdir=infra --recursive",
    "  security-scan:",
    `    name: security-scan (${c.securityTools})`,
    "    needs: validate-iac",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    `      - name: ${c.securityTools}`,
    "        run: |",
    `          ${c.securityCmd}`,
    "  policy-as-code:",
    "    name: policy-as-code (conftest / OPA)",
    "    needs: security-scan",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - name: conftest test",
    "        run: conftest test --policy policies/opa/ governance/*.tf",
    "  plan:",
    "    name: what-if-plan",
    "    needs: policy-as-code",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: hashicorp/setup-terraform@v3",
    ...authStep(cloud),
    "      - name: terraform plan (detailed-exitcode)",
    "        run: |",
    "          terraform -chdir=infra init -input=false",
    `          ${PLAN_GATE_BLOCK}`,
    "      - uses: actions/upload-artifact@v4",
    "        with: { name: tfplan, path: infra/tfplan, retention-days: 14 }",
  ];

  for (const env of ENVS) {
    lines.push(...deployJob(env, cloud, c));
  }
  return lines.join("\n");
}
