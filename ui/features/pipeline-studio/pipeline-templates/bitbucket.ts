import type { Cloud } from "../../../components/arch-editor/types";
import {
  cloudCmds, ENVS, HEADER, MANUAL_GATE, PLAN_GATE_BLOCK, rollbackBody,
  type Env,
} from "./shared";

function authCmd(cloud: Cloud): string {
  if (cloud === "aws") {
    return [
      "          - >",
      "            aws sts assume-role-with-web-identity",
      "            --role-arn \"$AWS_ROLE_TO_ASSUME\"",
      "            --role-session-name bitbucket-$BITBUCKET_BUILD_NUMBER",
      "            --web-identity-token \"$BITBUCKET_STEP_OIDC_TOKEN\"",
      "            > /tmp/creds.json",
      "          - export AWS_ACCESS_KEY_ID=$(jq -r .Credentials.AccessKeyId /tmp/creds.json)",
      "          - export AWS_SECRET_ACCESS_KEY=$(jq -r .Credentials.SecretAccessKey /tmp/creds.json)",
      "          - export AWS_SESSION_TOKEN=$(jq -r .Credentials.SessionToken /tmp/creds.json)",
    ].join("\n");
  }
  return [
    "          - >",
    "            az login --service-principal --username $AZURE_CLIENT_ID",
    "            --tenant $AZURE_TENANT_ID --federated-token $BITBUCKET_STEP_OIDC_TOKEN",
    "          - az account set --subscription $AZURE_SUBSCRIPTION_ID",
  ].join("\n");
}

function deployStep(env: Env, cloud: Cloud, c = cloudCmds(cloud)): string {
  const manual = MANUAL_GATE[env];
  const lines: string[] = [
    `      - step:`,
    `          name: 'deploy-${env}'`,
    `          deployment: ${env}`,
    `          oidc: true`,
    `          image: hashicorp/terraform:1.9.8`,
  ];
  if (manual) lines.push(`          trigger: manual`);
  lines.push(
    `          script:`,
    authCmd(cloud),
    `          - export TF_VAR_environment=${env}`,
    `          - terraform -chdir=infra init -input=false`,
    `          - |`,
    `            ${PLAN_GATE_BLOCK}`,
    `          - terraform -chdir=infra apply -input=false -auto-approve tfplan || apply_failed=1`,
    `          - |`,
    `            if [ "${"${apply_failed:-0}"}" = "1" ]; then`,
    `              ${rollbackBody(env)}`,
    `              exit 1`,
    `            fi`,
    `          - |`,
    `            ${c.postDeployCmd}`,
  );
  return lines.join("\n");
}

export function emitYaml(cloud: Cloud): string {
  const c = cloudCmds(cloud);
  const parts: string[] = [
    HEADER,
    "",
    "image: hashicorp/terraform:1.9.8",
    "",
    "definitions:",
    "  steps:",
    "    - step: &validate-iac",
    "        name: 'validate-iac'",
    "        script:",
    "          - terraform -chdir=infra fmt -check -recursive",
    "          - terraform -chdir=infra init -backend=false",
    "          - terraform -chdir=infra validate",
    "          - apk add --no-cache curl unzip",
    "          - curl -fsSL https://github.com/terraform-linters/tflint/releases/latest/download/tflint_linux_amd64.zip -o /tmp/tf.zip",
    "          - unzip /tmp/tf.zip -d /usr/local/bin",
    "          - tflint --chdir=infra --recursive",
    `    - step: &security-scan`,
    `        name: 'security-scan (${c.securityTools})'`,
    `        image: python:3.12-alpine`,
    `        script:`,
    `          - pip install --quiet checkov`,
    `          - |`,
    `            ${c.securityCmd}`,
    "    - step: &policy-as-code",
    "        name: 'policy-as-code (conftest / OPA)'",
    "        image: openpolicyagent/conftest:latest",
    "        script:",
    "          - conftest test --policy policies/opa/ governance/*.tf",
    "    - step: &plan",
    "        name: 'what-if-plan'",
    "        oidc: true",
    "        image: hashicorp/terraform:1.9.8",
    "        script:",
    authCmd(cloud),
    "          - terraform -chdir=infra init -input=false",
    "          - |",
    `            ${PLAN_GATE_BLOCK}`,
    "        artifacts:",
    "          - infra/tfplan",
    "",
    "pipelines:",
    "  branches:",
    "    main:",
    "      - step: *validate-iac",
    "      - step: *security-scan",
    "      - step: *policy-as-code",
    "      - step: *plan",
  ];
  for (const env of ENVS) {
    parts.push(deployStep(env, cloud, c));
  }
  return parts.join("\n");
}
