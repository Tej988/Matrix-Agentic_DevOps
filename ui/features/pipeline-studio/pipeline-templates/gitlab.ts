import type { Cloud } from "../../../components/arch-editor/types";
import {
  cloudCmds, ENVS, HEADER, MANUAL_GATE, PLAN_GATE_BLOCK, rollbackBody,
  type Env,
} from "./shared";

function authBlock(cloud: Cloud): string {
  if (cloud === "aws") {
    // GitLab's id_tokens block + aws sts assume-role-with-web-identity.
    return [
      "  id_tokens:",
      "    AWS_TOKEN:",
      "      aud: https://gitlab.com",
      "  before_script:",
      "    - >",
      "      aws sts assume-role-with-web-identity",
      "      --role-arn \"$AWS_ROLE_TO_ASSUME\"",
      "      --role-session-name gitlab-${CI_JOB_ID}",
      "      --web-identity-token \"$AWS_TOKEN\"",
      "      --duration-seconds 3600",
      "      > /tmp/creds.json",
      "    - export AWS_ACCESS_KEY_ID=$(jq -r .Credentials.AccessKeyId /tmp/creds.json)",
      "    - export AWS_SECRET_ACCESS_KEY=$(jq -r .Credentials.SecretAccessKey /tmp/creds.json)",
      "    - export AWS_SESSION_TOKEN=$(jq -r .Credentials.SessionToken /tmp/creds.json)",
    ].join("\n");
  }
  return [
    "  id_tokens:",
    "    AZURE_TOKEN:",
    "      aud: api://AzureADTokenExchange",
    "  before_script:",
    "    - >",
    "      az login --service-principal --username $AZURE_CLIENT_ID",
    "      --tenant $AZURE_TENANT_ID --federated-token $AZURE_TOKEN",
    "    - az account set --subscription $AZURE_SUBSCRIPTION_ID",
  ].join("\n");
}

function deployJob(env: Env, cloud: Cloud, c = cloudCmds(cloud)): string {
  const manual = MANUAL_GATE[env];
  return [
    `deploy-${env}:`,
    `  stage: deploy-${env}`,
    `  image: hashicorp/terraform:1.9.8`,
    authBlock(cloud),
    `  variables:`,
    `    TF_VAR_environment: ${env}`,
    `  environment:`,
    `    name: ${env}`,
    `  script:`,
    `    - terraform -chdir=infra init -input=false`,
    `    - |`,
    `      ${PLAN_GATE_BLOCK}`,
    `    - terraform -chdir=infra apply -input=false -auto-approve tfplan`,
    `    - |`,
    `      ${c.postDeployCmd}`,
    `  after_script:`,
    `    - |`,
    `      if [ "$CI_JOB_STATUS" = "failed" ]; then`,
    `        ${rollbackBody(env)}`,
    `      fi`,
    `  rules:`,
    `    - if: $CI_COMMIT_BRANCH == "main"`,
    `      when: ${manual ? "manual" : "on_success"}`,
    `  allow_failure: false`,
  ].join("\n");
}

export function emitYaml(cloud: Cloud): string {
  const c = cloudCmds(cloud);
  const parts: string[] = [
    HEADER,
    "",
    "stages:",
    "  - validate-iac",
    "  - security-scan",
    "  - policy-as-code",
    "  - plan",
    ...ENVS.map((e) => `  - deploy-${e}`),
    "",
    "default:",
    "  image: hashicorp/terraform:1.9.8",
    "  tags: [docker]",
    "",
    "validate-iac:",
    "  stage: validate-iac",
    "  script:",
    "    - terraform -chdir=infra fmt -check -recursive",
    "    - terraform -chdir=infra init -backend=false",
    "    - terraform -chdir=infra validate",
    "    - apk add --no-cache curl && curl -fsSL https://github.com/terraform-linters/tflint/releases/latest/download/tflint_linux_amd64.zip -o /tmp/tf.zip && unzip /tmp/tf.zip -d /usr/local/bin",
    "    - tflint --chdir=infra --recursive",
    "",
    `security-scan:`,
    `  stage: security-scan`,
    `  image: python:3.12-alpine`,
    `  script:`,
    `    - pip install --quiet checkov`,
    `    - |`,
    `      ${c.securityCmd}`,
    "",
    "policy-as-code:",
    "  stage: policy-as-code",
    "  image: openpolicyagent/conftest:latest",
    "  script:",
    "    - conftest test --policy policies/opa/ governance/*.tf",
    "",
    "plan:",
    "  stage: plan",
    "  image: hashicorp/terraform:1.9.8",
    authBlock(cloud),
    "  script:",
    "    - terraform -chdir=infra init -input=false",
    "    - |",
    `      ${PLAN_GATE_BLOCK}`,
    "  artifacts:",
    "    paths: [infra/tfplan]",
    "    expire_in: 14 days",
    "",
  ];
  for (const env of ENVS) {
    parts.push(deployJob(env, cloud, c), "");
  }
  return parts.join("\n");
}
