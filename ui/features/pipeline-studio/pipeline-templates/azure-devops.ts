import type { Cloud } from "../../../components/arch-editor/types";
import {
  cloudCmds, ENVS, HEADER, MANUAL_GATE, PLAN_GATE_BLOCK, rollbackBody,
  type Env,
} from "./shared";

function authTask(cloud: Cloud): string[] {
  if (cloud === "aws") {
    return [
      "          - task: AWSShellScript@1",
      "            displayName: 'AWS OIDC federated login'",
      "            inputs:",
      "              awsCredentials: 'matrix-aws-oidc'",
      "              regionName: '$(AWS_REGION)'",
      "              scriptType: 'inline'",
      "              inlineScript: |",
      "                echo \"[matrix] using OIDC role $(AWS_ROLE_TO_ASSUME)\"",
    ];
  }
  return [
    "          - task: AzureCLI@2",
    "            displayName: 'Azure login (service connection)'",
    "            inputs:",
    "              azureSubscription: 'matrix-azure-oidc'",
    "              scriptType: bash",
    "              scriptLocation: inlineScript",
    "              addSpnToEnvironment: true",
    "              inlineScript: |",
    "                echo \"[matrix] subscription $(az account show --query id -o tsv)\"",
  ];
}

function applyTask(cloud: Cloud): string {
  if (cloud === "aws") {
    return [
      "          - task: AWSShellScript@1",
      "            name: apply",
      "            displayName: 'terraform apply'",
      "            inputs:",
      "              awsCredentials: 'matrix-aws-oidc'",
      "              regionName: '$(AWS_REGION)'",
      "              scriptType: 'inline'",
      "              inlineScript: |",
      "                terraform -chdir=infra init -input=false",
      "                terraform -chdir=infra apply -input=false -auto-approve tfplan",
    ].join("\n");
  }
  return [
    "          - task: AzureCLI@2",
    "            name: apply",
    "            displayName: 'terraform apply'",
    "            inputs:",
    "              azureSubscription: 'matrix-azure-oidc'",
    "              scriptType: bash",
    "              scriptLocation: inlineScript",
    "              addSpnToEnvironment: true",
    "              inlineScript: |",
    "                terraform -chdir=infra init -input=false",
    "                terraform -chdir=infra apply -input=false -auto-approve tfplan",
  ].join("\n");
}

function deployStage(env: Env, cloud: Cloud, c = cloudCmds(cloud)): string {
  const prev = env === "dev" ? "Plan" : `Deploy_${prevEnv(env)}`;
  const approvals = MANUAL_GATE[env]
    ? `    # Attach an Approvals + Checks block to the '${env}' Environment in ADO -> Pipelines -> Environments`
    : `    # Auto-promote: no approval on environment '${env}'`;
  return [
    `- stage: Deploy_${env}`,
    `  displayName: 'deploy-${env}'`,
    `  dependsOn: ${prev}`,
    `  condition: succeeded()`,
    approvals,
    `  jobs:`,
    `    - deployment: deploy_${env}`,
    `      environment: ${env}`,
    `      variables:`,
    `        TF_VAR_environment: ${env}`,
    `      strategy:`,
    `        runOnce:`,
    `          deploy:`,
    `            steps:`,
    `              - checkout: self`,
    `              - task: TerraformInstaller@1`,
    `                inputs: { terraformVersion: '1.9.8' }`,
    indent(authTask(cloud), 6),
    `              - bash: |`,
    `                  ${PLAN_GATE_BLOCK}`,
    `                displayName: 're-plan against ${env}'`,
    indent([applyTask(cloud)], 6),
    `              - bash: |`,
    `                  ${c.postDeployCmd}`,
    `                displayName: 'post-deploy compliance (${c.upper})'`,
    `                condition: succeeded()`,
    `              - bash: |`,
    `                  ${rollbackBody(env)}`,
    `                displayName: 'rollback-on-failure (${env})'`,
    `                condition: failed()`,
  ].join("\n");
}

function prevEnv(env: Env): Env {
  const i = ENVS.indexOf(env);
  return ENVS[i - 1] ?? "dev";
}

function indent(lines: string[], spaces: number): string {
  const pad = " ".repeat(spaces);
  return lines.map((l) => pad + l).join("\n");
}

export function emitYaml(cloud: Cloud): string {
  const c = cloudCmds(cloud);
  const parts: string[] = [
    HEADER,
    "",
    "trigger:",
    "  branches: { include: [main] }",
    "pr:",
    "  branches: { include: ['*'] }",
    "",
    "pool:",
    "  vmImage: 'ubuntu-latest'",
    "",
    "variables:",
    "  TF_IN_AUTOMATION: 'true'",
    "",
    "stages:",
    "- stage: Validate",
    "  displayName: 'validate-iac'",
    "  jobs:",
    "    - job: validate",
    "      steps:",
    "        - task: TerraformInstaller@1",
    "          inputs: { terraformVersion: '1.9.8' }",
    "        - bash: |",
    "            terraform -chdir=infra fmt -check -recursive",
    "            terraform -chdir=infra init -backend=false",
    "            terraform -chdir=infra validate",
    "          displayName: 'terraform fmt + validate'",
    "        - bash: |",
    "            curl -fsSL https://github.com/terraform-linters/tflint/releases/latest/download/tflint_linux_amd64.zip -o /tmp/tf.zip",
    "            unzip /tmp/tf.zip -d /usr/local/bin",
    "            tflint --chdir=infra --recursive",
    "          displayName: 'tflint'",
    "",
    `- stage: Security`,
    `  displayName: 'security-scan (${c.securityTools})'`,
    `  dependsOn: Validate`,
    `  jobs:`,
    `    - job: security`,
    `      steps:`,
    `        - bash: |`,
    `            ${c.securityCmd}`,
    `          displayName: '${c.securityTools}'`,
    "",
    "- stage: Policy",
    "  displayName: 'policy-as-code (conftest / OPA)'",
    "  dependsOn: Security",
    "  jobs:",
    "    - job: policy",
    "      steps:",
    "        - bash: |",
    "            conftest test --policy policies/opa/ governance/*.tf",
    "          displayName: 'conftest'",
    "",
    "- stage: Plan",
    "  displayName: 'what-if-plan'",
    "  dependsOn: Policy",
    "  jobs:",
    "    - job: plan",
    "      steps:",
    "        - task: TerraformInstaller@1",
    "          inputs: { terraformVersion: '1.9.8' }",
    indent(authTask(cloud), 0).replace(/^ {10}/gm, "        "),
    "        - bash: |",
    `            ${PLAN_GATE_BLOCK}`,
    "          displayName: 'terraform plan (detailed-exitcode)'",
    "        - publish: 'infra/tfplan'",
    "          artifact: tfplan",
    "",
  ];
  for (const env of ENVS) {
    parts.push(deployStage(env, cloud, c), "");
  }
  return parts.join("\n");
}
